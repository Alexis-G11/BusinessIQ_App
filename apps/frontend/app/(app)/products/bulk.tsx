import { Redirect } from 'expo-router';

/** Bulk paste now lives in the importer, which handles any number of rows. */
export default function BulkAddScreen() {
  return <Redirect href={'/(app)/products/import?tab=paste' as never} />;
}
