import React from 'react';
import { OwedScreen } from '@/components/finance/OwedScreen';

/** Money the business still owes suppliers: stock bought on credit and unpaid bills. */
export default function PayablesScreen() {
  return <OwedScreen which="payables" />;
}
