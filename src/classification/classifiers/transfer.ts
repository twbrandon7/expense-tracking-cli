import { TransactionClassifier, TransactionRow } from '../../types';
import { parseNoteMetadata } from './types';

export class TransferClassifier implements TransactionClassifier<{ counterparty: string }> {
  readonly id = 'transfer';

  match(row: TransactionRow, options: { counterparty: string }): boolean {
    if (row.type !== 'expense' || !options.counterparty) return false;
    return parseNoteMetadata(row.note).counterparty === options.counterparty;
  }
}
