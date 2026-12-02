import { Redirect } from 'expo-router';

/** Inventory is now the "All stock" tab of the Stock page. */
export default function InventoryRedirect() {
  return <Redirect href={'/(app)/stock?tab=all' as never} />;
}
