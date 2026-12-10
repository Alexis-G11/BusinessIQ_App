import React from 'react';
import { Redirect } from 'expo-router';

/** Now a tab of Financial Obligations. */
export default function PayablesScreen() { return <Redirect href={'/(app)/obligations?tab=payables' as never} />; }
