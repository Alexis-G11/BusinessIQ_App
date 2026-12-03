import React from 'react';
import { Redirect } from 'expo-router';

/** The old Dashboard is now part of Analytics. */
export default function Home() {
  return <Redirect href={'/(app)/analytics' as never} />;
}
