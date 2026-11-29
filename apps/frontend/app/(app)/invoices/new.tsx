import { Redirect } from 'expo-router';

/** An invoice is a sale to a named customer that isn't paid yet: record it on the sale screen. */
export default function NewInvoiceRedirect() {
  return <Redirect href={'/(app)/sales/new?invoice=1' as never} />;
}
