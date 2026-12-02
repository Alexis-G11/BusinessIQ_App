import { Redirect } from 'expo-router';

/** Scanning now happens inside "Add one product": its Barcode field takes a USB or Bluetooth scanner. */
export default function BarcodeRedirect() {
  return <Redirect href={'/(app)/products/new' as never} />;
}
