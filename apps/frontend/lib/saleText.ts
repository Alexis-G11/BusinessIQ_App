/** "2 × Bread 500g, 1 × Milk 1L +3 more" */
export function itemsText(items?: { name: string; quantity: number }[], show = 3): string {
  if (!items?.length) return '';
  const head = items.slice(0, show).map((i) => `${i.quantity.toLocaleString()} × ${i.name}`).join(', ');
  return items.length > show ? `${head} +${items.length - show} more` : head;
}
