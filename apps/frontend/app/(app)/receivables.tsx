import React from 'react';
import { OwedScreen } from '@/components/finance/OwedScreen';

/** Money customers still owe the business. */
export default function ReceivablesScreen() {
  return <OwedScreen which="receivables" />;
}
