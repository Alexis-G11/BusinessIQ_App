import { colors } from '@/theme';

export interface NavSection {
  label: string;
  items: NavItem[];
}

export interface NavItem {
  label: string;
  href: string;
  icon: string; // lucide icon name
  roles?: string[]; // restrict to roles; undefined = all
}

export const navSections: NavSection[] = [
  {
    label: 'Overview',
    items: [
      { label: 'Today', href: '/(app)/today', icon: 'CalendarCheck' },
      { label: 'Analytics', href: '/(app)/analytics', icon: 'TrendingUp' },
      { label: 'Business Health', href: '/(app)/health', icon: 'Activity' },
    ],
  },
  {
    label: 'Operations',
    items: [
      { label: 'Sales & POS', href: '/(app)/sales', icon: 'ShoppingCart' },
      { label: 'Products & Services', href: '/(app)/products', icon: 'Package' },
      { label: 'Inventory', href: '/(app)/stock?tab=all', icon: 'Boxes' },
      { label: 'Stock alerts', href: '/(app)/stock?tab=low', icon: 'Bell' },
      { label: 'Contacts', href: '/(app)/customers', icon: 'Users' },
      { label: 'Payments', href: '/(app)/payments', icon: 'CreditCard' },
    ],
  },
  {
    label: 'Finance',
    items: [
      { label: 'Expenses', href: '/(app)/expenses', icon: 'Receipt' },
      { label: 'Receivables', href: '/(app)/receivables', icon: 'ArrowDownToLine' },
      { label: 'Payables', href: '/(app)/payables', icon: 'ArrowUpFromLine' },
      { label: 'Reports', href: '/(app)/reports', icon: 'BarChart3' },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { label: 'AI Assistant', href: '/(app)/ai-assistant', icon: 'Sparkles' },
      { label: 'WhatsApp', href: '/(app)/settings/whatsapp', icon: 'MessageCircle' },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { label: 'Team', href: '/(app)/settings/team', icon: 'UserCog' },
      { label: 'Plan', href: '/(app)/billing', icon: 'BadgeCheck' },
      { label: 'Settings', href: '/(app)/settings', icon: 'Settings' },
      { label: 'Setup guide', href: '/(app)/setup-guide', icon: 'ClipboardCheck' },
      { label: 'Help', href: '/(app)/help', icon: 'HelpCircle' },
      { label: 'Rate BusinessIQ', href: '/(app)/feedback', icon: 'Star' },
    ],
  },
];
