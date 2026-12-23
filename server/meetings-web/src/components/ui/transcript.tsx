"use client"

// From chatcn, chat, voice and agent UI for shadcn: https://chatcn.dev
// Maeve: Conversation, ConversationContent, ScrollToBottom and StreamingCaret are exported so the
// Ask Maeve chat reuses the same stick-to-bottom thread.

import * as React from "react"
import { forwardRef, createElement, type SVGAttributes, type ForwardRefExoticComponent, type RefAttributes } from "react"
import { cn } from "@/lib/utils"

/** chatcn theme variables and utilities this file uses, light and dark. */
const CHATCN_CSS = ":root{--chatcn-accent:var(--chatcn-gray-1000);--chatcn-alpha-500:oklch(0 0 0 / 0.14);--chatcn-alpha-600:oklch(0 0 0 / 0.2);--chatcn-bg:oklch(1 0 0);--chatcn-border:var(--chatcn-gray-400);--chatcn-border-strong:var(--chatcn-gray-600);--chatcn-card:oklch(1 0 0);--chatcn-ease-out:cubic-bezier(0.23, 1, 0.32, 1);--chatcn-ease-standard:ease;--chatcn-fg:var(--chatcn-gray-1000);--chatcn-fg-faint:var(--chatcn-gray-700);--chatcn-fg-muted:var(--chatcn-gray-900);--chatcn-fg-subtle:var(--chatcn-gray-800);--chatcn-fill:var(--chatcn-gray-100);--chatcn-fill-active:var(--chatcn-gray-300);--chatcn-fill-hover:var(--chatcn-gray-200);--chatcn-gray-100:oklch(0.970 0 0);--chatcn-gray-1000:oklch(0.145 0 0);--chatcn-gray-200:oklch(0.950 0 0);--chatcn-gray-300:oklch(0.930 0 0);--chatcn-gray-400:oklch(0.910 0 0);--chatcn-gray-600:oklch(0.800 0 0);--chatcn-gray-700:oklch(0.700 0 0);--chatcn-gray-800:oklch(0.525 0 0);--chatcn-gray-900:oklch(0.440 0 0);--chatcn-press-scale:0.97;--chatcn-press-scale-icon:0.94;--chatcn-primary:var(--chatcn-gray-1000);--chatcn-primary-fg:var(--chatcn-bg);--chatcn-primary-hover:var(--chatcn-gray-900);--chatcn-radius-lg:12px;--chatcn-radius-md:8px;--chatcn-radius-sm:6px;--chatcn-radius-xl:16px;--chatcn-radius-xs:4px;--chatcn-red:oklch(0.560 0.200 27);--chatcn-scrollbar:var(--chatcn-alpha-500);--chatcn-scrollbar-hover:var(--chatcn-alpha-600);--chatcn-shadow-md:0 0 0 1px oklch(0 0 0 / 0.06), 0 2px 4px -1px oklch(0 0 0 / 0.06), 0 8px 16px -4px oklch(0 0 0 / 0.08);--chatcn-shadow-sm:0 0 0 1px oklch(0 0 0 / 0.06), 0 1px 2px -1px oklch(0 0 0 / 0.06), 0 2px 4px oklch(0 0 0 / 0.04);--chatcn-shadow-xs:0 0 0 1px oklch(0 0 0 / 0.08), 0 1px 2px oklch(0 0 0 / 0.04);--chatcn-surface:oklch(1 0 0)}.dark{--chatcn-accent:var(--chatcn-gray-1000);--chatcn-alpha-500:oklch(1 0 0 / 0.16);--chatcn-alpha-600:oklch(1 0 0 / 0.24);--chatcn-bg:oklch(0.145 0 0);--chatcn-border:var(--chatcn-gray-400);--chatcn-border-strong:var(--chatcn-gray-600);--chatcn-card:oklch(0.175 0 0);--chatcn-fg:var(--chatcn-gray-1000);--chatcn-fg-faint:var(--chatcn-gray-700);--chatcn-fg-muted:var(--chatcn-gray-900);--chatcn-fg-subtle:var(--chatcn-gray-800);--chatcn-fill:var(--chatcn-gray-100);--chatcn-fill-active:var(--chatcn-gray-300);--chatcn-fill-hover:var(--chatcn-gray-200);--chatcn-gray-100:oklch(0.195 0 0);--chatcn-gray-1000:oklch(0.970 0 0);--chatcn-gray-200:oklch(0.225 0 0);--chatcn-gray-300:oklch(0.255 0 0);--chatcn-gray-400:oklch(0.285 0 0);--chatcn-gray-600:oklch(0.410 0 0);--chatcn-gray-700:oklch(0.500 0 0);--chatcn-gray-800:oklch(0.620 0 0);--chatcn-gray-900:oklch(0.720 0 0);--chatcn-primary:var(--chatcn-gray-1000);--chatcn-primary-fg:var(--chatcn-bg);--chatcn-primary-hover:var(--chatcn-gray-900);--chatcn-red:oklch(0.700 0.175 22);--chatcn-scrollbar:var(--chatcn-alpha-500);--chatcn-scrollbar-hover:var(--chatcn-alpha-600);--chatcn-shadow-md:0 0 0 1px oklch(1 0 0 / 0.09), inset 0 1px 0 oklch(1 0 0 / 0.04), 0 8px 16px -4px oklch(0 0 0 / 0.5);--chatcn-shadow-sm:0 0 0 1px oklch(1 0 0 / 0.08), inset 0 1px 0 oklch(1 0 0 / 0.03), 0 2px 4px oklch(0 0 0 / 0.4);--chatcn-shadow-xs:0 0 0 1px oklch(1 0 0 / 0.08), 0 1px 2px oklch(0 0 0 / 0.4);--chatcn-surface:oklch(0.205 0 0)}.chatcn-focus{}.chatcn-focus:focus-visible{outline: 2px solid var(--chatcn-accent); outline-offset: 2px;}.chatcn-spin{animation: chatcn-spin 0.8s linear infinite;}.chatcn-scroll{scrollbar-width: thin; scrollbar-color: var(--chatcn-scrollbar) transparent;}.chatcn-scroll:hover{scrollbar-color: var(--chatcn-scrollbar-hover) transparent;}.chatcn-scroll::-webkit-scrollbar{width: 10px; height: 10px;}.chatcn-scroll::-webkit-scrollbar-track, .chatcn-scroll::-webkit-scrollbar-corner{background: transparent;}.chatcn-scroll::-webkit-scrollbar-thumb{background-color: var(--chatcn-scrollbar); background-clip: content-box; border: 3px solid transparent; border-radius: 9999px;}.chatcn-scroll::-webkit-scrollbar-thumb:hover{background-color: var(--chatcn-scrollbar-hover);}.chatcn-scroll-fade{}@supports (animation-timeline: scroll()){.chatcn-scroll-fade{mask-size: 100% calc(100% + 24px); mask-repeat: no-repeat; animation: chatcn-scroll-fade linear both; animation-timeline: scroll(self); animation-range: 0 48px;}}@keyframes chatcn-spin { to { transform: rotate(360deg); } }@keyframes chatcn-scroll-fade { from { mask-image: linear-gradient(to bottom, transparent, #000 24px); mask-position: 0 -24px; } to { mask-image: linear-gradient(to bottom, transparent, #000 24px); mask-position: 0 0; } }@media (prefers-reduced-motion: reduce){:root{--chatcn-press-scale:1;--chatcn-press-scale-icon:1;--chatcn-enter-scale:1}}"
if (typeof document !== "undefined" && !document.getElementById("chatcn-transcript")) {
  const style = document.createElement("style")
  style.id = "chatcn-transcript"
  style.textContent = CHATCN_CSS
  document.head.appendChild(style)
}

/* -------------------------------------------------------------------------------------------------
 * Types
 * -----------------------------------------------------------------------------------------------*/

export type TranscriptRole = "user" | "assistant" | "system"

export interface TranscriptSegment {
  id: string
  role: TranscriptRole
  /** Speaker label override, for example "Noor". */
  speaker?: string
  /** Settled text. */
  text: string
  /** Words the recognizer has not settled yet, appended in a lighter gray. */
  interim?: string
  /** Milliseconds from the start of the session. Shown as m:ss. */
  at?: number
  /** `voice` (spoken, the default) or `text` (typed while in text mode). */
  channel?: "voice" | "text"
  /** Barge-in: the assistant was cut off. `text` is what was spoken before the cut. */
  interrupted?: boolean
  /** The rest of the reply that was never spoken, shown struck after the cut. */
  unspoken?: string
  /** Still being spoken or streamed. Shows the streaming caret. */
  live?: boolean
}

export interface TranscriptProps extends Omit<React.ComponentProps<"div">, "children"> {
  segments: TranscriptSegment[]
  /** Label for user segments. Default "You". */
  userLabel?: string
  /** Label for assistant segments. Default "Assistant". */
  assistantLabel?: string
  /** Stick to the bottom while new speech arrives. Any upward scroll releases it. Default true. */
  follow?: boolean
  /** Makes timestamps buttons that seek playback to that moment, in ms. */
  onSeek?: (ms: number) => void
  /** The segment being played back. Highlighted and kept in view. */
  activeId?: string
  /** Default true. */
  showTimestamps?: boolean
  /**
   * `stacked`: speaker and time above the text, for live conversation. `inline`: a time and
   * speaker gutter at the start of every line, dense, for meeting capture and playback.
   */
  layout?: "stacked" | "inline"
  /** Shown while there are no segments. */
  empty?: React.ReactNode
  /** Accessible name of the transcript. Default "Transcript". */
  label?: string
  /** Read finished assistant segments to screen readers, once, never word by word. Default true. */
  announce?: boolean
}

interface Group {
  key: string
  role: TranscriptRole
  speaker: string
  segments: TranscriptSegment[]
}

function groupSegments(
  segments: TranscriptSegment[],
  labels: { user: string; assistant: string },
): Group[] {
  const groups: Group[] = []
  for (const segment of segments) {
    const speaker =
      segment.speaker ??
      (segment.role === "user" ? labels.user : segment.role === "assistant" ? labels.assistant : "")
    const last = groups[groups.length - 1]
    if (
      last &&
      segment.role !== "system" &&
      last.role === segment.role &&
      last.speaker === speaker
    ) {
      last.segments.push(segment)
    } else {
      groups.push({ key: segment.id, role: segment.role, speaker, segments: [segment] })
    }
  }
  return groups
}

/* -------------------------------------------------------------------------------------------------
 * Body
 * -----------------------------------------------------------------------------------------------*/

interface BodyProps {
  segments: TranscriptSegment[]
  groups: Group[]
  layout: "stacked" | "inline"
  showTimestamps: boolean
  onSeek?: (ms: number) => void
  activeId?: string
  empty?: React.ReactNode
  announce: boolean
  announceFn?: (text: string) => void
}

/** Announces finished assistant segments through the conversation's live region. */
function useAnnounce(
  segments: TranscriptSegment[],
  enabled: boolean,
  announce?: (t: string) => void,
) {
  const seen = React.useRef<Set<string> | null>(null)
  React.useEffect(() => {
    // History present on mount is not read out.
    if (seen.current === null) {
      seen.current = new Set(segments.filter((s) => !s.live && !s.interim).map((s) => s.id))
      return
    }
    if (!enabled || !announce) return
    for (const s of segments) {
      if (s.role !== "assistant" || s.live || s.interim || seen.current.has(s.id)) continue
      seen.current.add(s.id)
      const text = s.text.trim()
      if (text) announce(s.interrupted ? `${text} (interrupted)` : text)
    }
  }, [segments, enabled, announce])
}

interface IconProps extends SVGAttributes<SVGSVGElement> {
  /** Width and height. Number means px. Default 24. */
  size?: number | string
  /** Stroke width in viewBox units (24 grid). Default 1.5. */
  strokeWidth?: number | string
  /** Keep the rendered stroke at `strokeWidth` px at any size. */
  absoluteStrokeWidth?: boolean
  /** Stroke color. Default currentColor. */
  color?: string
  /** Accessible name. Renders <title> and sets role="img"; without it the icon is aria-hidden. */
  title?: string
}

export type Icon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>

/** Shape elements an icon may contain. */
type IconElement = "path" | "circle" | "rect" | "ellipse" | "line" | "polyline" | "polygon"

/** An icon's drawing: a flat list of [element, attributes] pairs, lucide compatible. */
export type IconNode = ReadonlyArray<readonly [IconElement, Readonly<Record<string, string>>]>

const toPascal = (name: string): string =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")

/**
 * Builds a React icon component from an icon node.
 * `name` is the kebab-case icon name, used for the class `chatcn-icon-<name>` and displayName.
 */
export function createIcon(name: string, iconNode: IconNode): Icon {
  // biome-ignore lint/correctness/noComponentHookFactories: runs once per icon at module load
  const Component = forwardRef<SVGSVGElement, IconProps>(function ChatcnIcon(
    {
      size = 24,
      strokeWidth = 1.5,
      absoluteStrokeWidth = false,
      color = "currentColor",
      title,
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const stroke = absoluteStrokeWidth
      ? (Number(strokeWidth) * 24) / Number.parseFloat(String(size))
      : strokeWidth
    const labelled = Boolean(title || rest["aria-label"] || rest["aria-labelledby"])
    return createElement(
      "svg",
      {
        ref,
        xmlns: "http://www.w3.org/2000/svg",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: color,
        strokeWidth: stroke,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "data-slot": "icon",
        className: className
          ? `chatcn-icon chatcn-icon-${name} ${className}`
          : `chatcn-icon chatcn-icon-${name}`,
        ...(labelled ? { role: "img" } : { "aria-hidden": true }),
        ...rest,
      },
      title ? createElement("title", null, title) : null,
      ...iconNode.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs })),
      children,
    )
  })
  Component.displayName = `${toPascal(name)}Icon`
  return Component
}

const iconNode: IconNode = [
  ["path", {"d":"M2.75 10.5v3"}],
  ["path", {"d":"M6.45 7v10"}],
  ["path", {"d":"M10.15 3.5v17"}],
  ["path", {"d":"M13.85 8.5v7"}],
  ["path", {"d":"M17.55 5.5v13"}],
  ["path", {"d":"M21.25 10.5v3"}],
]

const AudioLinesIcon: Icon = /* @__PURE__ */ createIcon("audio-lines", iconNode)

/* -------------------------------------------------------------------------------------------------
 * Helpers
 * -----------------------------------------------------------------------------------------------*/

function formatTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

function spokenTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  const parts: string[] = []
  if (m) parts.push(`${m} ${m === 1 ? "minute" : "minutes"}`)
  parts.push(`${s} ${s === 1 ? "second" : "seconds"}`)
  return parts.join(" ")
}

/* -------------------------------------------------------------------------------------------------
 * Parts
 * -----------------------------------------------------------------------------------------------*/

function Timestamp({
  ms,
  speaker,
  onSeek,
  className,
}: {
  ms: number
  speaker: string
  onSeek?: (ms: number) => void
  className?: string
}) {
  const text = formatTime(ms)
  if (!onSeek) {
    return (
      <time
        dateTime={`PT${Math.floor(ms / 1000)}S`}
        className={cn("text-[0.75rem]/[1rem] text-(color:--chatcn-fg-subtle) tabular-nums", className)}
      >
        {text}
      </time>
    )
  }
  return (
    <button
      type="button"
      onClick={() => onSeek(ms)}
      // Starts with the time it shows, so voice control can say "0:02".
      aria-label={`${text}, play from ${spokenTime(ms)}${speaker ? `, ${speaker}` : ""}`}
      data-slot="transcript-seek"
      className={cn(
        "chatcn-focus text-[0.75rem]/[1rem] text-(color:--chatcn-fg-subtle) rounded-(--chatcn-radius-xs) -mx-1 px-1 tabular-nums",
        "hover:bg-(color:--chatcn-fill-hover) hover:text-(color:--chatcn-fg) transition-colors duration-150",
        "relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']",
        className,
      )}
    >
      {text}
    </button>
  )
}

const iconNode2: IconNode = [
  ["path", {"d":"M5.5 5h13a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3"}],
  ["path", {"d":"M6.5 9.25h.01"}],
  ["path", {"d":"M6.5 12.25h.01"}],
  ["path", {"d":"M10.17 9.25h.01"}],
  ["path", {"d":"M10.17 12.25h.01"}],
  ["path", {"d":"M13.83 9.25h.01"}],
  ["path", {"d":"M13.83 12.25h.01"}],
  ["path", {"d":"M17.5 9.25h.01"}],
  ["path", {"d":"M17.5 12.25h.01"}],
  ["path", {"d":"M8 15.5h8"}],
]

const KeyboardIcon: Icon = /* @__PURE__ */ createIcon("keyboard", iconNode2)

type StreamingCaretStatus = "streaming" | "waiting" | "done"

interface StreamingCaretProps extends Omit<React.ComponentProps<"span">, "children"> {
  /**
   * `streaming` is solid, `waiting` blinks slowly, `done` removes the caret. Defaults to
   * `streaming`.
   */
  status?: StreamingCaretStatus
  /**
   * Pass the streamed text (or anything that changes with each token). While it keeps changing
   * the caret stays solid; once it holds still for `idleMs` the caret starts to blink.
   */
  activity?: unknown
  /** Quiet time before the caret switches to blinking. Defaults to 600 ms. */
  idleMs?: number
}

/**
 * The signature mark: a small rounded square that means "the model is writing here". It sits on
 * the text baseline at 0.55em, so it scales with whatever text it follows. Solid while tokens flow,
 * a slow 1.2 s blink only while waiting, gone when done. Static under reduced motion.
 */
export function StreamingCaret({
  status = "streaming",
  activity,
  idleMs = 600,
  className,
  ...props
}: StreamingCaretProps) {
  const [idle, setIdle] = React.useState(false)
  const tracking = activity !== undefined && status === "streaming"

  React.useEffect(() => {
    if (!tracking) return
    setIdle(false)
    const id = window.setTimeout(() => setIdle(true), idleMs)
    return () => window.clearTimeout(id)
  }, [activity, tracking, idleMs])

  if (status === "done") return null
  const blinking = status === "waiting" || (tracking && idle)

  return (
    <span
      aria-hidden="true"
      data-slot="streaming-caret"
      data-caret-state={blinking ? "waiting" : "streaming"}
      className={cn(
        "bg-(color:--chatcn-accent) ms-0.5 inline-block size-[0.55em] translate-y-[0.04em] rounded-[0.12em] align-baseline forced-colors:bg-[CanvasText]",
        blinking &&
          "animate-[chatcn-caret-blink_1.2s_steps(1,end)_infinite] motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  )
}

/** The text of one segment: settled words, interim words, the cut and the unspoken rest. */
function SegmentText({ segment }: { segment: TranscriptSegment }) {
  const typed = segment.channel === "text"
  return (
    <>
      {typed ? (
        <span className="me-1.5 inline-flex translate-y-[0.12em] align-baseline">
          <KeyboardIcon aria-hidden="true" className="text-(color:--chatcn-fg-subtle) size-[1em]" />
          <span className="sr-only">Typed: </span>
        </span>
      ) : null}
      {segment.text}
      {segment.interim ? (
        <span data-slot="transcript-interim" className="text-(color:--chatcn-fg-subtle)">
          {segment.text && !/\s$/.test(segment.text) ? " " : ""}
          {segment.interim}
        </span>
      ) : null}
      {segment.interrupted ? (
        <>
          {/* The cut: a hairline at the exact point the user spoke over the reply. */}
          <span
            aria-hidden="true"
            data-slot="transcript-cut"
            className="bg-(color:--chatcn-accent) mx-1 inline-block h-[1.05em] w-px translate-y-[0.18em] align-baseline"
          />
          {segment.unspoken ? (
            <span
              data-slot="transcript-unspoken"
              className="text-(color:--chatcn-fg-subtle) decoration-(color:--chatcn-border-strong) line-through"
            >
              <span className="sr-only">Not spoken: </span>
              {segment.unspoken}
            </span>
          ) : null}
          <span className="text-[0.75rem]/[1rem] text-(color:--chatcn-fg-subtle) ms-2 font-medium whitespace-nowrap">
            Interrupted
          </span>
        </>
      ) : null}
      {segment.live ? (
        <StreamingCaret activity={`${segment.text}${segment.interim ?? ""}`} />
      ) : null}
    </>
  )
}

function TranscriptBody({
  segments,
  groups,
  layout,
  showTimestamps,
  onSeek,
  activeId,
  empty,
  announce,
  announceFn,
}: BodyProps) {
  useAnnounce(segments, announce, announceFn)

  if (segments.length === 0) {
    return (
      <div
        data-slot="transcript-empty"
        className="flex min-h-40 flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
      >
        {empty ?? (
          <>
            <AudioLinesIcon aria-hidden="true" className="text-(color:--chatcn-fg-subtle) size-5" />
            <p className="text-[0.8125rem]/[1.25rem] text-(color:--chatcn-fg-subtle) max-w-60 text-pretty">
              What you and the assistant say appears here as you talk.
            </p>
          </>
        )}
      </div>
    )
  }

  if (layout === "inline") {
    return (
      <div data-slot="transcript-lines" className="flex flex-col">
        {groups.flatMap((group) =>
          group.segments.map((segment, i) => {
            const active = segment.id === activeId
            if (group.role === "system") {
              return (
                <p
                  key={segment.id}
                  data-slot="transcript-system"
                  className="text-[0.75rem]/[1rem] text-(color:--chatcn-fg-subtle) py-2 text-center"
                >
                  {segment.text}
                </p>
              )
            }
            return (
              <div
                key={segment.id}
                data-slot="transcript-segment"
                data-role={segment.role}
                data-active={active ? "" : undefined}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "rounded-(--chatcn-radius-md) -mx-2 grid grid-cols-[auto_1fr] items-baseline gap-x-3 px-2 py-1 sm:grid-cols-[auto_5.5rem_1fr]",
                  "transition-colors duration-150",
                  active && "bg-(color:--chatcn-fill)",
                  i === 0 && "not-first:mt-2",
                )}
              >
                <span className="w-10">
                  {showTimestamps && segment.at !== undefined ? (
                    <Timestamp ms={segment.at} speaker={group.speaker} onSeek={onSeek} />
                  ) : null}
                </span>
                <span
                  title={group.speaker}
                  className={cn(
                    "text-[0.8125rem]/[1.25rem] text-(color:--chatcn-fg) truncate leading-[22px] font-medium max-sm:col-start-2",
                    i > 0 && "max-sm:hidden sm:invisible",
                  )}
                >
                  {group.speaker}
                </span>
                <p
                  className={cn(
                    "text-[0.875rem]/[1.25rem] tracking-[-0.003em] min-w-0 leading-[22px] text-pretty [overflow-wrap:anywhere] max-sm:col-start-2",
                    active || segment.role === "user" ? "text-(color:--chatcn-fg)" : "text-(color:--chatcn-fg-muted)",
                  )}
                >
                  <SegmentText segment={segment} />
                </p>
              </div>
            )
          }),
        )}
      </div>
    )
  }

  return (
    <>
      {groups.map((group) => {
        if (group.role === "system") {
          const segment = group.segments[0] as TranscriptSegment
          return (
            <div
              key={group.key}
              data-slot="transcript-system"
              className="text-[0.75rem]/[1rem] text-(color:--chatcn-fg-subtle) flex items-center gap-3 text-center"
            >
              <span aria-hidden="true" className="bg-(color:--chatcn-border) h-px flex-1" />
              <span>
                {segment.text}
                {showTimestamps && segment.at !== undefined ? (
                  <span className="tabular-nums"> · {formatTime(segment.at)}</span>
                ) : null}
              </span>
              <span aria-hidden="true" className="bg-(color:--chatcn-border) h-px flex-1" />
            </div>
          )
        }
        const first = group.segments[0] as TranscriptSegment
        return (
          <section
            key={group.key}
            data-slot="transcript-group"
            data-role={group.role}
            aria-label={group.speaker}
            className="flex flex-col gap-1"
          >
            <header className="flex h-5 items-baseline gap-2">
              <span className="text-[0.8125rem]/[1.25rem] text-(color:--chatcn-fg-muted) font-medium">
                {group.speaker}
              </span>
              {showTimestamps && first.at !== undefined ? (
                <Timestamp ms={first.at} speaker={group.speaker} onSeek={onSeek} />
              ) : null}
            </header>
            <div className="flex flex-col gap-2">
              {group.segments.map((segment) => {
                const active = segment.id === activeId
                return (
                  <p
                    key={segment.id}
                    data-slot="transcript-segment"
                    data-role={segment.role}
                    data-active={active ? "" : undefined}
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "text-[0.9375rem]/[1.5rem] tracking-[-0.006em] text-(color:--chatcn-fg) max-w-[68ch] text-pretty [overflow-wrap:anywhere]",
                      "rounded-(--chatcn-radius-sm) -mx-2 px-2 transition-colors duration-150",
                      active && "bg-(color:--chatcn-fill)",
                    )}
                  >
                    <SegmentText segment={segment} />
                  </p>
                )
              })}
            </div>
          </section>
        )
      })}
    </>
  )
}

/**
 * Stick-to-bottom scrolling for chat transcripts.
 *
 * - Follows growing content only while the reader is within `threshold` px of the bottom.
 * - Any upward wheel, touch, key or scrollbar drag releases it in the same event. It never fights.
 * - Scrolling back down into the threshold, or calling `scrollToBottom`, re-engages it.
 * - A new user turn scrolls near the top of the viewport, with a spacer below it so the reply
 *   streams into empty space instead of pushing the turn away (`anchor`).
 * - Content inserted above the viewport keeps the reading position (native `overflow-anchor`,
 *   with a manual fallback for engines without it).
 * - A ResizeObserver follows content that grows after render: images, code blocks, tool output.
 * - Follows with a critically damped chase, not a fixed-duration tween, because streamed content
 *   grows at unpredictable rates. Instant under reduced motion.
 */

/** Options for `useChatcnStickToBottom`. */
interface UseChatcnStickToBottomOptions {
  /** Distance from the bottom, in px, that still counts as at the bottom. Defaults to 64. */
  threshold?: number
  /**
   * Scroll each new user turn near the top of the viewport. `true` matches
   * `[data-slot="message"][data-role="user"]`; pass a selector to match something else, or
   * `false` to always stick to the bottom instead. Defaults to true.
   */
  anchor?: boolean | string
  /** Space kept above an anchored turn, in px. Defaults to 24. */
  anchorOffset?: number
  /** Start at the bottom on mount. Defaults to true. */
  initial?: boolean
}

/* -------------------------------------------------------------------------------------------------
 * Conversation
 * -----------------------------------------------------------------------------------------------*/

interface ConversationProps extends React.ComponentProps<"div">, UseChatcnStickToBottomOptions {}

/** Scroll behavior for imperative calls. `smooth` falls back to instant under reduced motion. */
type ChatcnScrollBehavior = "smooth" | "instant"

/** Return value of `useChatcnStickToBottom`. */
interface ChatcnStickToBottom {
  /** Attach to the scrolling element. */
  scrollRef: (element: HTMLElement | null) => void
  /** Attach to the element that wraps the messages (its size is observed). */
  contentRef: (element: HTMLElement | null) => void
  /** Attach to an empty element placed after the content, inside the scroller. */
  spacerRef: (element: HTMLElement | null) => void
  /** Within `threshold` px of the bottom. */
  isAtBottom: boolean
  /** Following new content. False from the first upward scroll until the reader returns. */
  isSticky: boolean
  /** More than one viewport away from the bottom. */
  isFar: boolean
  /** Messages that arrived below while the reader was scrolled up. Resets at the bottom. */
  unread: number
  /** Scroll to the bottom and stick again. */
  scrollToBottom: (options?: { behavior?: ChatcnScrollBehavior }) => void
  /** Scroll an element near the top of the viewport, keeping room below it for a reply. */
  scrollToTurn: (element: HTMLElement, options?: { behavior?: ChatcnScrollBehavior }) => void
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/** True when a nested element between `target` and `root` can still scroll in `dy`'s direction. */
function nestedCanScroll(target: EventTarget | null, root: HTMLElement, dy: number) {
  let node = target instanceof Element ? target : null
  while (node && node !== root) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight) {
      const overflow = getComputedStyle(node).overflowY
      if (overflow === "auto" || overflow === "scroll") {
        if (dy < 0 && node.scrollTop > 0) return true
        if (dy > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true
      }
    }
    node = node.parentElement
  }
  return false
}

function isEditable(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  )
}

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"])

const USER_TURN = '[data-slot="message"][data-role="user"]'

const MESSAGE = '[data-slot="message"]'

/** Stick-to-bottom scroll state and refs for a chat transcript. */
function useChatcnStickToBottom({
  threshold = 64,
  anchor = true,
  anchorOffset = 24,
  initial = true,
}: UseChatcnStickToBottomOptions = {}): ChatcnStickToBottom {
  const [scroller, setScroller] = React.useState<HTMLElement | null>(null)
  const [content, setContent] = React.useState<HTMLElement | null>(null)
  const spacer = React.useRef<HTMLElement | null>(null)

  const [isAtBottom, setAtBottom] = React.useState(true)
  const [isSticky, setSticky] = React.useState(true)
  const [isFar, setFar] = React.useState(false)
  const [unread, setUnread] = React.useState(0)

  // Mutable engine state. Lives in a ref so scroll handlers never re-render to read it.
  const s = React.useRef({
    sticky: true,
    /** Last scrollTop we wrote. Scroll events that land on it are ours, not the reader's. */
    written: -1,
    lastTop: 0,
    lastHeight: 0,
    raf: 0,
    target: null as null | (() => number),
    anchorEl: null as HTMLElement | null,
    mounted: false,
    unread: 0,
    touchY: 0,
    /** Manual scroll anchoring for engines without `overflow-anchor`. */
    keep: null as null | { node: Element; top: number },
  }).current

  const options = React.useRef({ threshold, anchor, anchorOffset })
  options.current = { threshold, anchor, anchorOffset }

  // Imperative helpers are created once per scroller and kept in a ref so the public functions
  // stay referentially stable.
  const api = React.useRef<{
    toBottom: (behavior?: ChatcnScrollBehavior) => void
    toTurn: (el: HTMLElement, behavior?: ChatcnScrollBehavior) => void
  } | null>(null)

  React.useEffect(() => {
    const el = scroller
    if (!el) return
    const nativeAnchoring =
      typeof CSS !== "undefined" && CSS.supports?.("overflow-anchor", "auto") === true

    const maxTop = () => Math.max(0, el.scrollHeight - el.clientHeight)
    const distance = () => maxTop() - el.scrollTop

    const write = (top: number) => {
      el.scrollTop = top
      s.written = el.scrollTop
      s.lastTop = el.scrollTop
    }

    const sync = () => {
      const d = distance()
      const atBottom = d <= options.current.threshold
      if (atBottom && s.unread) {
        s.unread = 0
        setUnread(0)
      }
      setAtBottom(atBottom)
      setFar(d > el.clientHeight)
      setSticky(s.sticky)
    }

    const stop = () => {
      if (s.raf) cancelAnimationFrame(s.raf)
      s.raf = 0
      s.target = null
    }

    const release = () => {
      stop()
      if (!s.sticky) return
      s.sticky = false
      setSticky(false)
    }

    /** Chase a moving target with exponential smoothing: fast, settles without overshoot. */
    const chase = (target: () => number, behavior: ChatcnScrollBehavior) => {
      s.target = target
      if (behavior === "instant" || prefersReducedMotion()) {
        stop()
        write(Math.min(target(), maxTop()))
        sync()
        return
      }
      if (s.raf) return
      let last = performance.now()
      const step = (now: number) => {
        const goal = s.target
        if (!goal) return
        const dt = Math.min(64, now - last)
        last = now
        const to = Math.min(goal(), maxTop())
        const from = el.scrollTop
        const gap = to - from
        if (Math.abs(gap) < 1) {
          write(to)
          s.raf = 0
          s.target = null
          sync()
          return
        }
        // Time constant of 70 ms: about 200 ms to cover most of any distance. scrollTop snaps to
        // whole pixels, so every frame moves at least one pixel or the chase would stall.
        const move = gap * (1 - Math.exp(-dt / 70))
        write(from + (Math.abs(move) < 1 ? Math.sign(gap) : move))
        s.raf = requestAnimationFrame(step)
      }
      s.raf = requestAnimationFrame(step)
    }

    const turnTop = (turn: HTMLElement) =>
      turn.getBoundingClientRect().top -
      el.getBoundingClientRect().top +
      el.scrollTop -
      options.current.anchorOffset

    /** Size the spacer so the anchored turn can reach the top while its reply is short. */
    const fitSpacer = () => {
      const pad = spacer.current
      if (!pad) return
      const turn = s.anchorEl
      if (!turn?.isConnected || !content) {
        s.anchorEl = null
        if (pad.style.height !== "0px") pad.style.height = "0px"
        return
      }
      const box = el.getBoundingClientRect()
      const contentBottom = content.getBoundingClientRect().bottom - box.top + el.scrollTop
      const need = Math.max(0, Math.ceil(turnTop(turn) + el.clientHeight - contentBottom))
      pad.style.height = `${need}px`
      // Once the reply fills the viewport the spacer is no longer needed.
      if (need === 0) s.anchorEl = null
    }

    const remember = () => {
      if (nativeAnchoring || !content) return
      const top = el.getBoundingClientRect().top
      for (const child of Array.from(content.children)) {
        const r = child.getBoundingClientRect()
        if (r.bottom > top) {
          s.keep = { node: child, top: r.top - top }
          return
        }
      }
      s.keep = null
    }

    const toBottom = (behavior: ChatcnScrollBehavior = "smooth") => {
      s.sticky = true
      setSticky(true)
      chase(maxTop, behavior)
    }

    const toTurn = (turn: HTMLElement, behavior: ChatcnScrollBehavior = "smooth") => {
      s.anchorEl = turn
      fitSpacer()
      s.sticky = true
      setSticky(true)
      chase(() => turnTop(turn), behavior)
    }

    api.current = { toBottom, toTurn }

    const onScroll = () => {
      const top = el.scrollTop
      const height = el.scrollHeight
      const ours = Math.abs(top - s.written) < 1.5
      if (!ours) {
        const movedUp = top < s.lastTop - 0.5
        // Content that shrinks clamps scrollTop upward; that is not the reader scrolling.
        const clamped = distance() < 1 && height < s.lastHeight
        if (movedUp && !clamped) release()
        else if (!movedUp && distance() <= options.current.threshold && !s.sticky) {
          s.sticky = true
        }
        s.written = -1
      }
      s.lastTop = top
      s.lastHeight = height
      remember()
      sync()
    }

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && el.scrollTop > 0 && !nestedCanScroll(event.target, el, -1)) release()
    }
    const onTouchStart = (event: TouchEvent) => {
      s.touchY = event.touches[0]?.clientY ?? 0
    }
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY ?? 0
      // Finger moving down scrolls the content up.
      if (y - s.touchY > 4 && !nestedCanScroll(event.target, el, -1)) release()
      s.touchY = y
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditable(event.target)) return
      if (UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey)) release()
    }

    const onResize = () => {
      fitSpacer()
      if (!nativeAnchoring && !s.sticky && s.keep?.node.isConnected) {
        const now = s.keep.node.getBoundingClientRect().top - el.getBoundingClientRect().top
        const delta = now - s.keep.top
        if (Math.abs(delta) > 0.5) write(el.scrollTop + delta)
      }
      // Streamed growth is a few lines at a time and glides. A jump of more than a viewport is
      // a history load or a layout change, so it lands instantly instead of scrolling past.
      if (s.sticky && !s.target) {
        chase(maxTop, s.mounted && distance() <= el.clientHeight ? "smooth" : "instant")
      }
      // Record growth only. On a shrink the browser clamps scrollTop and fires a scroll event;
      // onScroll needs the old, larger height to recognise that clamp and keep following.
      if (el.scrollHeight > s.lastHeight) s.lastHeight = el.scrollHeight
      remember()
      sync()
    }

    const ro = new ResizeObserver(onResize)
    ro.observe(el)
    if (content) ro.observe(content)

    const mo = new MutationObserver((records) => {
      if (!content) return
      const selector =
        options.current.anchor === false
          ? null
          : typeof options.current.anchor === "string"
            ? options.current.anchor
            : USER_TURN
      let turn: HTMLElement | null = null
      let added = 0
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (!(node instanceof HTMLElement)) continue
          const isMessage = node.matches(MESSAGE) || node.querySelector(MESSAGE)
          if (isMessage) added++
          if (!selector) continue
          const match = node.matches(selector)
            ? node
            : (node.querySelector<HTMLElement>(selector) ?? null)
          if (match) turn = match
        }
      }
      if (!s.mounted) return
      // Only a freshly sent turn anchors. A batch of many messages is history being restored,
      // and an older turn is history being prepended: neither moves the reader.
      if (turn && selector && added <= 2) {
        const all = content.querySelectorAll<HTMLElement>(selector)
        if (all[all.length - 1] === turn) {
          toTurn(turn)
          return
        }
      }
      if (added && !s.sticky) {
        s.unread += added
        setUnread(s.unread)
      }
    })
    if (content) mo.observe(content, { childList: true, subtree: true })

    el.addEventListener("scroll", onScroll, { passive: true })
    el.addEventListener("wheel", onWheel, { passive: true })
    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: true })
    el.addEventListener("keydown", onKeyDown)

    if (!s.mounted) {
      if (initial) write(maxTop())
      // Starting elsewhere means following only once the reader reaches the bottom.
      else s.sticky = distance() <= options.current.threshold
    }
    s.lastHeight = el.scrollHeight
    remember()
    sync()
    // Messages present at mount never anchor and never count as unread.
    const ready = requestAnimationFrame(() => {
      s.mounted = true
    })

    return () => {
      cancelAnimationFrame(ready)
      stop()
      ro.disconnect()
      mo.disconnect()
      el.removeEventListener("scroll", onScroll)
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("keydown", onKeyDown)
    }
  }, [scroller, content, initial, s])

  const scrollToBottom = React.useCallback(
    (opts?: { behavior?: ChatcnScrollBehavior }) => api.current?.toBottom(opts?.behavior),
    [],
  )
  const scrollToTurn = React.useCallback(
    (element: HTMLElement, opts?: { behavior?: ChatcnScrollBehavior }) =>
      api.current?.toTurn(element, opts?.behavior),
    [],
  )
  const spacerRef = React.useCallback((element: HTMLElement | null) => {
    spacer.current = element
  }, [])

  return {
    scrollRef: setScroller,
    contentRef: setContent,
    spacerRef,
    isAtBottom,
    isSticky,
    isFar,
    unread,
    scrollToBottom,
    scrollToTurn,
  }
}

/* -------------------------------------------------------------------------------------------------
 * Context
 * -----------------------------------------------------------------------------------------------*/

interface ConversationContextValue {
  scrollRef: (element: HTMLElement | null) => void
  contentRef: (element: HTMLElement | null) => void
  spacerRef: (element: HTMLElement | null) => void
  /** Within the threshold of the bottom. */
  isAtBottom: boolean
  /** Following new content. */
  isSticky: boolean
  /** More than one viewport from the bottom. */
  isFar: boolean
  /** Messages that arrived below while the reader was scrolled up. */
  unread: number
  scrollToBottom: (options?: { behavior?: ChatcnScrollBehavior }) => void
  scrollToTurn: (element: HTMLElement, options?: { behavior?: ChatcnScrollBehavior }) => void
  /** Read text to screen readers through the conversation's polite live region. */
  announce: (text: string) => void
  /** False during the first render, so restored history does not animate in. */
  ready: boolean
}

const ConversationContext = React.createContext<ConversationContextValue | null>(null)

/**
 * The thread. Owns stick-to-bottom scrolling, the reply anchor and the live region.
 * Give it a height (or put it in a flex column) and place `ConversationContent` and
 * `ScrollToBottom` inside.
 */
export function Conversation({
  threshold,
  anchor,
  anchorOffset,
  initial,
  className,
  children,
  ...props
}: ConversationProps) {
  const stick = useChatcnStickToBottom({ threshold, anchor, anchorOffset, initial })
  const [message, setMessage] = React.useState("")
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => setReady(true), [])

  const announce = React.useCallback((text: string) => {
    // Clearing first makes repeated identical text announce again.
    setMessage("")
    requestAnimationFrame(() => setMessage(text))
  }, [])

  const value = React.useMemo<ConversationContextValue>(
    () => ({ ...stick, announce, ready }),
    [stick, announce, ready],
  )

  return (
    <ConversationContext.Provider value={value}>
      <div
        data-slot="conversation"
        data-at-bottom={stick.isAtBottom ? "" : undefined}
        className={cn("relative flex min-h-0 flex-col overflow-hidden", className)}
        {...props}
      >
        {children}
        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {message}
        </div>
      </div>
    </ConversationContext.Provider>
  )
}

/* -------------------------------------------------------------------------------------------------
 * ConversationContent
 * -----------------------------------------------------------------------------------------------*/

interface ConversationContentProps extends React.ComponentProps<"div"> {
  /** Class names for the scrolling viewport. `className` styles the message column. */
  viewportClassName?: string
  /** Accessible name of the transcript. */
  label?: string
}

/** Scroll state and controls of the nearest `Conversation`. Returns null outside one. */
export function useConversation() {
  return React.useContext(ConversationContext)
}

/**
 * The scrolling transcript. The viewport is a focusable `log` so keyboard users can scroll it;
 * the column inside is capped at 720 px with a 24 px gap between messages.
 */
export function ConversationContent({
  viewportClassName,
  label = "Conversation",
  className,
  children,
  ...props
}: ConversationContentProps) {
  const ctx = useConversation()
  if (!ctx) throw new Error("ConversationContent must be used inside Conversation.")
  return (
    <div
      ref={ctx.scrollRef}
      role="log"
      aria-label={label}
      // The log is silent: tokens are never read one by one. Finished replies are announced
      // through the conversation's live region instead.
      aria-live="off"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable regions must be focusable
      tabIndex={0}
      data-slot="conversation-viewport"
      className={cn(
        "chatcn-scroll chatcn-scroll-fade min-h-0 flex-1 overflow-y-auto outline-none [overflow-anchor:auto]",
        "focus-visible:outline-(color:--chatcn-accent) focus-visible:outline-2 focus-visible:-outline-offset-2",
        viewportClassName,
      )}
    >
      <div
        ref={ctx.contentRef}
        data-slot="conversation-content"
        className={cn(
          "mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 pt-8 pb-6 sm:px-6",
          className,
        )}
        {...props}
      >
        {children}
      </div>
      <div
        ref={ctx.spacerRef}
        aria-hidden="true"
        data-slot="conversation-spacer"
        className="pointer-events-none shrink-0 [overflow-anchor:none]"
      />
    </div>
  )
}

/** Connects the body to the conversation's announcer. */
function FollowingBody(props: Omit<BodyProps, "announceFn">) {
  const ctx = useConversation()
  return <TranscriptBody {...props} announceFn={ctx?.announce} />
}

interface ScrollToBottomProps extends Omit<React.ComponentProps<"button">, "children"> {
  /**
   * When the pill shows. `far` waits until the reader is more than one viewport up, or until a
   * new message lands below them. `away` shows as soon as they leave the bottom. Defaults to `far`.
   */
  when?: "far" | "away"
  /** Show the unread count next to the arrow. Defaults to true. */
  showUnread?: boolean
  /** Force the pill on or off, for example to keep it hidden while a dialog is open. */
  visible?: boolean
}

const iconNode3: IconNode = [
  ["path", {"d":"m5.5 12.5 4.73 4.73a2.5 2.5 0 0 0 3.54 0l4.73-4.73"}],
  ["path", {"d":"M12 5v9"}],
]

const ArrowDownIcon: Icon = /* @__PURE__ */ createIcon("arrow-down", iconNode3)

/**
 * Jump-to-latest pill. Floats at the bottom center of the nearest `Conversation`, fades in with
 * 4 px of travel over 150 ms, and re-engages stick-to-bottom when pressed. When messages land
 * below the reader, the round arrow opens sideways into "3 new" and closes again once read.
 */
export function ScrollToBottom({
  when = "far",
  showUnread = true,
  visible,
  className,
  onClick,
  ...props
}: ScrollToBottomProps) {
  const ctx = useConversation()
  if (!ctx) throw new Error("ScrollToBottom must be used inside Conversation.")
  const { isAtBottom, isFar, unread, scrollToBottom } = ctx
  const show = visible ?? (when === "away" ? !isAtBottom : isFar || (!isAtBottom && unread > 0))
  const count = showUnread && unread > 0 ? unread : 0
  // Keep the last count while the label closes, so it never collapses around an empty string.
  const [shown, setShown] = React.useState(count)
  if (count > 0 && count !== shown) setShown(count)
  const label = count
    ? `${count} new ${count === 1 ? "message" : "messages"}, scroll to latest`
    : "Scroll to latest"

  return (
    <button
      type="button"
      aria-label={label}
      aria-hidden={show ? undefined : true}
      tabIndex={show ? undefined : -1}
      data-slot="scroll-to-bottom"
      data-visible={show ? "" : undefined}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) scrollToBottom({ behavior: "smooth" })
      }}
      className={cn(
        "chatcn-focus absolute inset-x-0 bottom-4 z-10 mx-auto flex h-8 w-fit items-center rounded-full px-2",
        "bg-(color:--chatcn-card) text-(color:--chatcn-fg-muted) shadow-(--chatcn-shadow-md) text-[0.8125rem]/[1.25rem] font-medium tabular-nums select-none",
        "hover:text-(color:--chatcn-fg) active:scale-(--chatcn-press-scale) [&_svg]:size-4 [&_svg]:shrink-0",
        // Exit is 0.75x the enter. Under reduced motion the travel goes and only the fade remains.
        "ease-(--chatcn-ease-out) transition-[opacity,translate,color,scale] duration-150",
        "pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5 pointer-coarse:after:content-['']",
        show
          ? "translate-y-0 opacity-100"
          : "pointer-events-none translate-y-1 opacity-0 duration-110",
        "motion-reduce:translate-y-0 motion-reduce:transition-opacity",
        className,
      )}
      {...props}
    >
      <ArrowDownIcon aria-hidden="true" />
      {/* 0fr to 1fr: the pill widens from its center as the label opens, and nothing reflows. */}
      <span
        aria-hidden="true"
        data-slot="scroll-to-bottom-count"
        data-open={count ? "" : undefined}
        className={cn(
          "grid grid-cols-[0fr] opacity-0 data-[open]:grid-cols-[1fr] data-[open]:opacity-100",
          "ease-(--chatcn-ease-out) transition-[grid-template-columns,opacity] duration-200",
          "motion-reduce:transition-opacity",
        )}
      >
        <span className="overflow-hidden whitespace-nowrap">
          <span className="ps-1.5 pe-1">{shown > 99 ? "99+" : shown} new</span>
        </span>
      </span>
    </button>
  )
}

/* -------------------------------------------------------------------------------------------------
 * Transcript
 * -----------------------------------------------------------------------------------------------*/

/**
 * Live voice transcript. Groups consecutive lines by speaker, shows unsettled words in a lighter
 * gray, marks typed lines with a keyboard glyph and cuts interrupted replies at the exact point
 * the user spoke over them. Follows new speech while you are at the bottom and lets go the moment
 * you scroll up. Timestamps become seek buttons when `onSeek` is set.
 */
export function Transcript({
  segments,
  userLabel = "You",
  assistantLabel = "Assistant",
  follow = true,
  onSeek,
  activeId,
  showTimestamps = true,
  layout = "stacked",
  empty,
  label = "Transcript",
  announce = true,
  className,
  ...props
}: TranscriptProps) {
  const groups = React.useMemo(
    () => groupSegments(segments, { user: userLabel, assistant: assistantLabel }),
    [segments, userLabel, assistantLabel],
  )
  const contentClass = cn(
    "max-w-none px-4 sm:px-5",
    layout === "inline" ? "gap-0 py-3" : "gap-5 py-4",
    segments.length === 0 && "min-h-full",
  )

  // Playback: keep the active line in view. Instant under reduced motion.
  const staticRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (follow || !activeId) return
    const root = staticRef.current
    const el = root?.querySelector<HTMLElement>(`[data-active]`)
    if (!root || !el) return
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    // Scroll the transcript only. scrollIntoView would also move the page while it plays.
    const box = root.getBoundingClientRect()
    const line = el.getBoundingClientRect()
    const delta =
      line.top < box.top
        ? line.top - box.top
        : line.bottom > box.bottom
          ? line.bottom - box.bottom
          : 0
    if (delta) root.scrollBy({ top: delta, behavior: reduced ? "auto" : "smooth" })
  }, [activeId, follow])

  // Static scrolling: mark which edges hide lines, so they fade instead of cutting a line in half.
  React.useLayoutEffect(() => {
    const el = staticRef.current
    if (follow || !el) return
    const update = () => {
      el.toggleAttribute("data-scroll-top", el.scrollTop > 1)
      el.toggleAttribute("data-scroll-bottom", el.scrollTop + el.clientHeight < el.scrollHeight - 1)
    }
    update()
    el.addEventListener("scroll", update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => {
      el.removeEventListener("scroll", update)
      observer.disconnect()
    }
  }, [follow])

  const body = {
    segments,
    groups,
    layout,
    showTimestamps,
    onSeek,
    activeId,
    empty,
    announce,
  }

  if (!follow) {
    return (
      <div
        data-slot="transcript"
        data-layout={layout}
        className={cn("relative flex min-h-0 flex-1 flex-col overflow-hidden", className)}
        {...props}
      >
        <div
          ref={staticRef}
          role="log"
          aria-label={label}
          aria-live="off"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable regions must be focusable
          tabIndex={0}
          className={cn(
            "chatcn-scroll min-h-0 flex-1 overflow-y-auto outline-none",
            "focus-visible:outline-(color:--chatcn-accent) focus-visible:outline-2 focus-visible:-outline-offset-2",
            "[--edge-bottom:black] [--edge-top:black] [--fade-bottom:0px] [--fade-top:0px]",
            "data-[scroll-top]:[--edge-top:transparent] data-[scroll-top]:[--fade-top:1.5rem]",
            "data-[scroll-bottom]:[--edge-bottom:transparent] data-[scroll-bottom]:[--fade-bottom:2rem]",
            "[mask-image:linear-gradient(to_bottom,var(--edge-top),black_var(--fade-top),black_calc(100%-var(--fade-bottom)),var(--edge-bottom))]",
            // Keyboard scrolling reads every line at full strength.
            "focus-visible:[mask-image:none]",
          )}
        >
          <div className={cn("flex flex-col", contentClass)}>
            <TranscriptBody {...body} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <Conversation
      anchor={false}
      data-slot="transcript"
      data-layout={layout}
      className={cn("min-h-0 flex-1", className)}
      {...props}
    >
      <ConversationContent label={label} className={contentClass}>
        <FollowingBody {...body} />
      </ConversationContent>
      <ScrollToBottom when="away" showUnread={false} />
    </Conversation>
  )
}

export default Transcript
