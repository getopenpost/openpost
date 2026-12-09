// Filter chips: a visible fill and border at rest, a stronger fill on hover,
// and a heavier selected state that does not rely on colour alone.
export const filterChipClass =
	'inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm transition-[background-color,border-color,color] [transition-duration:var(--theme-duration-fast)] outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50';

const idle =
	'border-border bg-muted/60 font-medium text-foreground hover:border-foreground/30 hover:bg-foreground/[0.08]';
const selected =
	'border-primary bg-navigation-active font-semibold text-navigation-active-foreground hover:bg-navigation-active';

export function filterChip(isSelected: boolean): string {
	return `${filterChipClass} ${isSelected ? selected : idle}`;
}
