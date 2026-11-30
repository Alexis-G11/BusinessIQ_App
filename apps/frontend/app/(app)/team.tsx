import { Redirect } from 'expo-router';

/** Old address for the team page; the team is managed in Settings. */
export default function TeamRedirect() {
  return <Redirect href={'/(app)/settings/team' as never} />;
}
