import { Redirect } from 'expo-router';

/** Stock alerts are now the "Running low" tab of the Stock page. */
export default function AlertsRedirect() {
  return <Redirect href={'/(app)/stock?tab=low' as never} />;
}
