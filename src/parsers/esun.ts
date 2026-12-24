import fs from 'fs';
import pdfParse from 'pdf-parse';
import { BankParser, ParserContext, TransactionRow } from '../types';

// The PDF positions the original amount and TWD debit in separate columns.
// Keep their boundary when converting the page into transaction lines.
async function renderDebitPage(page: {
  getTextContent(): Promise<{ items: { str: string; transform: number[] }[] }>;
}): Promise<string> {
  const { items } = await page.getTextContent();
  const lines = new Map<number, typeof items>();
  for (const item of items) {
    const y = item.transform[5];
    const line = lines.get(y) || [];
    line.push(item);
    lines.set(y, line);
  }

  return Array.from(lines.values(), line => {
    const columns = line.sort((a, b) => a.transform[4] - b.transform[4]);
    // The 臺幣金額 column starts at x=537 in the E.SUN debit layout.
    const left = columns.filter(item => item.transform[4] < 537).map(item => item.str).join('');
    const right = columns.filter(item => item.transform[4] >= 537).map(item => item.str).join('');
    return right ? `${left} ${right}` : left;
  }).join('\n');
}

export class EsunDebitPdfParser implements BankParser {
  readonly id = 'esun-debit';

  async parse(filePath: string, context: ParserContext): Promise<TransactionRow[]> {
    if (!fs.existsSync(filePath)) {
      throw new Error(`PDF file not found: ${filePath}`);
    }

    const dataBuffer = fs.readFileSync(filePath);
    const pdfSource = context.password ? { data: dataBuffer, password: context.password } : dataBuffer;
    const pdfData = await pdfParse(pdfSource as any, { pagerender: renderDebitPage });
    const text = pdfData.text;

    if (!text || text.trim().length === 0) {
      throw new Error(`pdf-parse extracted empty text from ${filePath}`);
    }

    const rows: TransactionRow[] = [];
    const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);

    let currentCard = '';
    let currentSection: 'header' | 'cashback' | 'consumption' | 'footer' = 'header';

    // Regex for card number: 卡號： 5110-XXXX-XXXX-1480
    const cardRegex = /卡號[：:]\s*(?<card>[0-9X\-]+)/i;

    // Foreign transaction: 07/0107/03VULTR BY CONSTANT USA MATAWAN 07/02USD6.35 202
    const foreignRegex = /^(?<txDate>\d{2}\/\d{2})(?<deductDate>\d{2}\/\d{2})\s*(?<desc>.+?)\s+(?<fxDate>\d{2}\/\d{2})\s*(?<foreignCur>[A-Z]{3}|NT\$|\$)\s*(?<foreignAmt>[\d,]+(?:\.\d+)?)\s+(?<twdAmt>[\d,]+(?:\.\d+)?)$/;

    // Cashback line: 08/1008/10DEBIT 基本回饋-4 or -4.00
    const cashbackRegex = /^(?<txDate>\d{2}\/\d{2})(?<deductDate>\d{2}\/\d{2})\s*(?<desc>.+?)\s*-(?<amount>[\d,]+(?:\.\d+)?)$/;

    // Standard transaction line (domestic / fee): 07/0607/09　樂購蝦皮... 908 or 07/0107/03　國外交易服務費3
    const standardRegex = /^(?<txDate>\d{2}\/\d{2})(?<deductDate>\d{2}\/\d{2})\s*(?<desc>.+?)\s*(?<amount>[\d,]+(?:\.\d+)?)$/;

    for (const line of lines) {
      // 1. Detect card number
      const cardMatch = line.match(cardRegex);
      if (cardMatch && cardMatch.groups?.card) {
        currentCard = cardMatch.groups.card.replace(/-/g, '').slice(-4);
        continue;
      }

      // 2. Detect section headers
      if (line.includes('本期回饋金明細')) {
        currentSection = 'cashback';
        continue;
      }
      if (line.includes('本期消費明細')) {
        currentSection = 'consumption';
        continue;
      }
      if (line.includes('本期合計金額') || line.includes('本期回饋金合計') || line.startsWith('※')) {
        continue;
      }

      // Skip lines before table headers
      if (currentSection === 'header') {
        continue;
      }

      // 3. Match Cashback
      if (currentSection === 'cashback') {
        const cbMatch = line.match(cashbackRegex);
        if (cbMatch && cbMatch.groups) {
          const { txDate, desc, amount } = cbMatch.groups;
          const cleanDesc = desc.trim();
          const cleanAmount = parseFloat(amount.replace(/,/g, '')) || 0;
          const formattedDate = this.formatDate(txDate, context.billingPeriod);
          const note = currentCard ? `Card: ${currentCard}` : undefined;

          rows.push({
            transaction_date: formattedDate,
            description: cleanDesc,
            currency: 'TWD',
            amount: cleanAmount,
            type: 'income',
            note,
            parser: this.id,
            source_email_sender: context.emailSender,
            source_email_title: context.emailSubject,
            source_email_id: context.emailId,
          });
          continue;
        }
      }

      // 4. Match Consumption (foreign or standard)
      if (currentSection === 'consumption') {
        // Try foreign regex first
        const foreignMatch = line.match(foreignRegex);
        if (foreignMatch && foreignMatch.groups) {
          const { txDate, desc, fxDate, foreignCur, foreignAmt, twdAmt } = foreignMatch.groups;
          const cleanDesc = desc.trim();
          const cleanAmount = parseFloat(twdAmt.replace(/,/g, '')) || 0;
          const formattedDate = this.formatDate(txDate, context.billingPeriod);
          const noteParts: string[] = [];
          if (currentCard) noteParts.push(`Card: ${currentCard}`);
          noteParts.push(`Foreign: ${foreignCur} ${foreignAmt}`);
          if (fxDate) noteParts.push(`FX Date: ${fxDate}`);

          rows.push({
            transaction_date: formattedDate,
            description: cleanDesc,
            currency: 'TWD',
            amount: cleanAmount,
            type: 'expense',
            note: noteParts.join(', '),
            parser: this.id,
            source_email_sender: context.emailSender,
            source_email_title: context.emailSubject,
            source_email_id: context.emailId,
          });
          continue;
        }

        if (/^\d{2}\/\d{2}\d{2}\/\d{2}.*\d{2}\/\d{2}\s*(?:[A-Z]{3}|NT\$|\$)\s*[\d,.]/.test(line)) {
          throw new Error('Cannot separate the original and TWD amounts on an E.SUN debit transaction.');
        }

        // Try standard regex (domestic or foreign fee)
        const stdMatch = line.match(standardRegex);
        if (stdMatch && stdMatch.groups) {
          const { txDate, desc, amount } = stdMatch.groups;
          const cleanDesc = desc.trim();
          // Filter out header lines that accidentally match
          if (cleanDesc.includes('扣款日') || cleanDesc.includes('消費日') || cleanDesc.includes('合計')) {
            continue;
          }

          const cleanAmount = parseFloat(amount.replace(/,/g, '')) || 0;
          const formattedDate = this.formatDate(txDate, context.billingPeriod);
          const note = currentCard ? `Card: ${currentCard}` : undefined;

          rows.push({
            transaction_date: formattedDate,
            description: cleanDesc,
            currency: 'TWD',
            amount: cleanAmount,
            type: 'expense',
            note,
            parser: this.id,
            source_email_sender: context.emailSender,
            source_email_title: context.emailSubject,
            source_email_id: context.emailId,
          });
          continue;
        }
      }
    }

    if (rows.length === 0) {
      throw new Error(`EsunDebitPdfParser could not extract any transaction rows from ${filePath}`);
    }

    return rows;
  }

  private formatDate(mmdd: string, billingPeriod: { year: number; month: number }): string {
    const [monthStr, dayStr] = mmdd.split('/');
    const txMonth = parseInt(monthStr, 10);
    const txDay = parseInt(dayStr, 10);

    let year = billingPeriod.year;
    // If billing month is January and transaction month is December, transaction was in previous year
    if (billingPeriod.month === 1 && txMonth === 12) {
      year = billingPeriod.year - 1;
    }

    return `${year}-${String(txMonth).padStart(2, '0')}-${String(txDay).padStart(2, '0')}`;
  }
}
