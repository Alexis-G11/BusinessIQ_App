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
      { label: 'Business Health', href: '/(app)/health', icon: 'Activity' },
    ],
  },
  {
    label: 'Every day',
    items: [
      { label: 'Sales & POS', href: '/(app)/sales', icon: 'ShoppingCart' },
      { label: 'Products & Services', href: '/(app)/products', icon: 'Package' },
      { label: 'Inventory', href: '/(app)/stock?tab=all', icon: 'Boxes' },
      { label: 'Stock alerts', href: '/(app)/stock?tab=low', icon: 'Bell' },
      { label: 'Contacts', href: '/(app)/customers', icon: 'Users' },
      { label: 'Payments', href: '/(app)/payments', icon: 'CreditCard' },
      { label: 'Expenses', href: '/(app)/expenses', icon: 'Receipt' },
    ],
  },
  {
    // Shown on both plans; on Simple Business each carries a lock and opens the upgrade note.
    label: 'Full Business',
    items: [
      { label: 'Analytics', href: '/(app)/analytics', icon: 'TrendingUp' },
      { label: 'AI Assistant', href: '/(app)/ai-assistant', icon: 'Sparkles' },
      { label: 'Financial Obligations', href: '/(app)/obligations', icon: 'Scale' },
      { label: 'Reports', href: '/(app)/reports', icon: 'BarChart3' },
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
