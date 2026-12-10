import React from 'react';
import { Redirect } from 'expo-router';

/** Now a tab of Financial Obligations. */
export default function ReceivablesScreen() { return <Redirect href={'/(app)/obligations?tab=receivables' as never} />; }
