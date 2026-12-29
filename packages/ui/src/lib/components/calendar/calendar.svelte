<script lang="ts">
  import { Calendar as CalendarPrimitive } from "bits-ui";
  import CalendarCaption from "./calendar-caption.svelte";
  import CalendarCell from "./calendar-cell.svelte";
  import CalendarDay from "./calendar-day.svelte";
  import CalendarGrid from "./calendar-grid.svelte";
  import CalendarGridBody from "./calendar-grid-body.svelte";
  import CalendarGridHead from "./calendar-grid-head.svelte";
  import CalendarGridRow from "./calendar-grid-row.svelte";
  import CalendarHeadCell from "./calendar-head-cell.svelte";
  import CalendarHeader from "./calendar-header.svelte";
  import CalendarMonth from "./calendar-month.svelte";
  import CalendarMonths from "./calendar-months.svelte";
  import CalendarNav from "./calendar-nav.svelte";
  import CalendarNextButton from "./calendar-next-button.svelte";
  import CalendarPrevButton from "./calendar-prev-button.svelte";
  import { cn, type WithoutChildrenOrChild } from "../../utils.js";
  import type { ButtonVariant } from "../button/button.svelte";
  import { isEqualMonth, type DateValue } from "@internationalized/date";
  import type { Snippet } from "svelte";
  import { getUiMessages } from "../../messages.js";
  const m = getUiMessages();

  let {
    ref = $bindable(null),
    value = $bindable(),
    placeholder = $bindable(),
    class: className,
    weekdayFormat: weekdayFormatProp,
    buttonVariant = "ghost",
    captionLayout = "label",
    locale = "en-US",
    months: monthsProp,
    years,
    monthFormat: monthFormatProp,
    yearFormat = "numeric",
    day,
    captionAction,
    disableDaysOutsideMonth = false,
    ...restProps
  }: WithoutChildrenOrChild<CalendarPrimitive.RootProps> & {
    buttonVariant?: ButtonVariant;
    captionLayout?: "dropdown" | "dropdown-months" | "dropdown-years" | "label";
    months?: CalendarPrimitive.MonthSelectProps["months"];
    years?: CalendarPrimitive.YearSelectProps["years"];
    monthFormat?: CalendarPrimitive.MonthSelectProps["monthFormat"];
    yearFormat?: CalendarPrimitive.YearSelectProps["yearFormat"];
    day?: Snippet<[{ day: DateValue; outsideMonth: boolean }]>;
    captionAction?: Snippet;
  } = $props();

  const isArabicLocale = $derived(/^ar(?:-|$)/i.test(locale));
  const weekdayFormat = $derived(weekdayFormatProp ?? (isArabicLocale ? "narrow" : "short"));

  const monthFormat = $derived.by(() => {
    if (monthFormatProp) return monthFormatProp;
    if (captionLayout.startsWith("dropdown")) return "short";
    return "long";
  });
</script>

<!--
Discriminated Unions + Destructing (required for bindable) do not
get along, so we shut typescript up by casting `value` to `never`.
-->
<CalendarPrimitive.Root
  bind:value={value as never}
  bind:ref
  bind:placeholder
  {weekdayFormat}
  {disableDaysOutsideMonth}
  class={cn(
    "group/calendar max-w-full bg-background p-3 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(8)] [@media(pointer:coarse)]:[--cell-size:--spacing(11)] in-data-[slot=card-content]:bg-transparent in-data-[slot=popover-content]:bg-transparent",
    className,
  )}
  {locale}
  {monthFormat}
  {yearFormat}
  calendarLabel={m.calendar_label()}
  {...restProps}
>
  {#snippet children({ months, weekdays })}
    <CalendarMonths>
      <CalendarNav>
        <CalendarPrevButton variant={buttonVariant} />
        <CalendarNextButton variant={buttonVariant} />
      </CalendarNav>
      {#each months as month, monthIndex (month)}
        <CalendarMonth>
          <CalendarHeader>
            <CalendarCaption
              {captionLayout}
              months={monthsProp}
              {monthFormat}
              {years}
              {yearFormat}
              month={month.value}
              bind:placeholder
              {locale}
              {monthIndex}
            />
            {#if captionAction && monthIndex === 0}
              {@render captionAction()}
            {/if}
          </CalendarHeader>
          <CalendarGrid>
            <CalendarGridHead>
              <CalendarGridRow class="select-none">
                {#each weekdays as weekday, index (index)}
                  <CalendarHeadCell>
                    {isArabicLocale || weekdayFormat === "narrow" ? weekday : weekday.slice(0, 2)}
                  </CalendarHeadCell>
                {/each}
              </CalendarGridRow>
            </CalendarGridHead>
            <CalendarGridBody>
              {#each month.weeks as weekDates (weekDates)}
                <CalendarGridRow class="mt-1 w-full">
                  {#each weekDates as date (date)}
                    <CalendarCell {date} month={month.value}>
                      {#if day}
                        {@render day({
                          day: date,
                          outsideMonth: !isEqualMonth(date, month.value),
                        })}
                      {:else}
                        <CalendarDay />
                      {/if}
                    </CalendarCell>
                  {/each}
                </CalendarGridRow>
              {/each}
            </CalendarGridBody>
          </CalendarGrid>
        </CalendarMonth>
      {/each}
    </CalendarMonths>
  {/snippet}
</CalendarPrimitive.Root>
