import { TransactionClassifier } from '../../types';
import { HouseRentalClassifier } from './house-rental';
import { CarLoanClassifier } from './car-loan';
import { TelecomFeeClassifier } from './telecom-fee';
import { TransferClassifier } from './transfer';

export class ClassifierRegistry {
  private classifiers: Map<string, TransactionClassifier> = new Map();

  constructor(
    initialClassifiers: TransactionClassifier[] = [
      new HouseRentalClassifier(),
      new CarLoanClassifier(),
      new TelecomFeeClassifier(),
      new TransferClassifier(),
    ]
  ) {
    for (const classifier of initialClassifiers) {
      this.register(classifier);
    }
  }

  register(classifier: TransactionClassifier): this {
    this.classifiers.set(classifier.id, classifier);
    return this;
  }

  get(id: string): TransactionClassifier | undefined {
    return this.classifiers.get(id);
  }

  has(id: string): boolean {
    return this.classifiers.has(id);
  }
}

export const defaultClassifierRegistry = new ClassifierRegistry();
