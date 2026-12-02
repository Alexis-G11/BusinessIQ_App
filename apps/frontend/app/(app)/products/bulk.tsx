import { Redirect } from 'expo-router';

/** Lists are added from one place: Upload your list. */
export default function BulkRedirect() {
  return <Redirect href={'/(app)/products/import' as never} />;
}
