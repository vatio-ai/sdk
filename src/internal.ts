// What index.ts is built out of: the error type, the event emitter, the cable
// frame shapes, and the one place an error response turns into a VatioError.
//
// It was the shared core of two entry points, back when
// "@vatio-ai/sdk/inbox" was the other one -- a supervisor client this package
// had no business shipping to a page that only embeds the chat widget. That
// entry is gone (3.0.0) and the inbox owns its own client now, so this is
// simply index.ts's private half.
//
// Not a public module: nothing here is exported from the package. What is
// public is re-exported by name from index.ts.

// Long enough to ride out a tab that was backgrounded and throttled, short
// enough that a visitor who lost their wifi for a moment doesn't sit looking
// at a dead box.
export const RECONNECT_DELAYS = [500, 1000, 2000, 5000, 10000];

export type VatioEventName = "message" | "typing" | "status" | "error" | "feedback" | "update";
const EVENTS: VatioEventName[] = ["message", "typing", "status", "error", "feedback", "update"];

export type ChatStatus = "connected" | "reconnecting" | "polling" | "closed";

// The shape the API actually sends is a Rails serializer this file has no
// visibility into beyond the fields it reads (id, role) -- everything else
// passes through untouched, so callers get whatever the API adds without this
// type having to track it.
export interface VatioMessage {
  id: number;
  role: string;
  content?: string;
  // The visitor's own files. When the visitor sent only a file, `content` is
  // a stand-in ("Image") and `content_is_media_label` is true: draw the file,
  // not the word.
  attachments?: VatioAttachment[];
  // What the agent's reply puts under its text: one link (type "url"), or up
  // to ten options to tap (type "reply"). `content` still names each one as
  // the agent wrote it, for a client that draws none: to draw them, show
  // textWithoutButtons(message) and a button per entry under it, and send a
  // reply button's tap with chat.tap(button).
  buttons?: VatioButton[];
  // Cards the reply shows, two to ten, each with a picture, a title, a text
  // and a button (a link or an option). Each card's title is still a line of
  // `content`, which textWithoutButtons() leaves out.
  cards?: VatioCard[];
  // On the visitor's own message that was a tap: the option's id.
  button_id?: string | null;
  // A card the visitor confirms with a tap, on the reply that asked for it:
  // a tool that waits for their own yes. See VatioConfirmation.
  confirmation?: VatioConfirmation;
  [key: string]: unknown;
}

// What a confirmation card is doing:
//   pending     waiting for the tap: draw Confirm and Cancel (while
//               expires_at is ahead)
//   confirming  Confirm was tapped and the call is out
//   confirmed   done; `message` is the business's own words, when it gave any
//   failed      Confirm was tapped and it could not be done
//   cancelled   Cancel was tapped, or the agent called it off
//   expired     nobody tapped it in time
// Treat a status you do not know as closed.
export type VatioConfirmationStatus =
  | "pending"
  | "confirming"
  | "confirmed"
  | "failed"
  | "cancelled"
  | "expired"
  | (string & {});

// A card asking the visitor to confirm something the agent is about to do
// for them (book, pay, cancel). Only their tap answers it: answerConfirmation()
// on the chat. The agent cannot, and a "yes" typed in the chat does not.
export interface VatioConfirmation {
  id: string;
  status: VatioConfirmationStatus;
  /** What it will do, in the business's own words or the tool's. */
  text: string;
  expires_at: string | null;
  answered_at: string | null;
  /** What came of it, once it was done; null otherwise. */
  message: string | null;
}

export type ConfirmationAnswer = "confirm" | "cancel";

// Whether the card still takes a tap.
export function confirmationOpen(confirmation: VatioConfirmation | null | undefined, now: number = Date.now()): boolean {
  if (!confirmation || confirmation.status !== "pending") return false;
  return !confirmation.expires_at || Date.parse(confirmation.expires_at) > now;
}

// What a button says (`title`, in the visitor's language) and does:
//   url    opens `url`
//   reply  an option a tool returned: chat.tap(button) sends it, as the
//          visitor saying `title`, and the agent gets its `id` with it.
//          `description` is an optional line under the title.
// Skip a type you do not know.
export interface VatioButton {
  type: "url" | "reply" | (string & {});
  title: string;
  url?: string;
  id?: string;
  description?: string;
}

// A card the reply shows: draw them side by side, each with its picture,
// title, text and button. A card without a picture is still a card.
export interface VatioCard {
  title: string;
  text?: string | null;
  image?: string | null;
  button?: VatioButton | null;
}

// A file on a message, as history and send() return it. `url` is absolute
// and signed; it does not need the chat credential to load.
export interface VatioAttachment {
  id: number;
  filename: string;
  content_type: string;
  byte_size: number;
  kind: "image" | "audio" | "video" | "file";
  url: string | null;
}

// A message that changed after it was sent -- a voice note whose transcript
// is in, a confirmation card that was answered. Merge it into the message
// with that id; `confirmation` is only there when the card changed.
export interface VatioMessageUpdate {
  id: number;
  content: string;
  content_is_media_label: boolean;
  confirmation?: VatioConfirmation;
}

// What send() resolves to: the stored message, with its transcript (for a
// voice note) and where each file now lives.
export interface VatioSendResult {
  user_message_id: number;
  message?: VatioMessage;
}

export type FeedbackRating = "good" | "neutral" | "bad";

// A moment to ask the visitor how it went, offered by Vatio once per
// conversation when a request looks resolved. `rating` and `submittedAt` are
// set once they answered.
export interface VatioFeedback {
  agentName: string;
  messageId: number;
  /** The agent's own words to ask with, written for this conversation; null when there are none. */
  question: string | null;
  rating: FeedbackRating | null;
  submittedAt: string | null;
  dismissed: boolean;
}

export interface WireFeedback {
  agent_name: string;
  message_id: number;
  question?: string | null;
  rating: FeedbackRating | null;
  submitted_at: string | null;
  dismissed: boolean;
}

export function feedbackFrom(wire: WireFeedback | null | undefined): VatioFeedback | null {
  if (!wire) return null;
  return {
    agentName: wire.agent_name,
    messageId: wire.message_id,
    question: wire.question ?? null,
    rating: wire.rating,
    submittedAt: wire.submitted_at,
    dismissed: wire.dismissed
  };
}

export interface VatioErrorOptions {
  code?: string;
  status?: number | null;
}

export class VatioError extends Error {
  code: string;
  status: number | null;

  constructor(message: string, { code = "sdk_error", status = null }: VatioErrorOptions = {}) {
    super(message);
    this.name = "VatioError";
    this.code = code;
    this.status = status;
  }
}

export type EventPayloads = {
  message: VatioMessage;
  typing: boolean;
  status: ChatStatus;
  error: Error;
  feedback: VatioFeedback | null;
  update: VatioMessageUpdate;
};

export type Unsubscribe = () => void;

export class Emitter {
  private handlers = new Map<VatioEventName, Array<(payload: any) => void>>();

  on<E extends VatioEventName>(event: E, handler: (payload: EventPayloads[E]) => void): Unsubscribe {
    if (!EVENTS.includes(event)) {
      throw new VatioError(`unknown event ${JSON.stringify(event)}; expected one of ${EVENTS.join(", ")}`);
    }
    if (typeof handler !== "function") throw new VatioError("handler must be a function");

    const list = this.handlers.get(event) || [];
    list.push(handler);
    this.handlers.set(event, list);
    return () => this.off(event, handler);
  }

  off<E extends VatioEventName>(event: E, handler: (payload: EventPayloads[E]) => void): void {
    const list = this.handlers.get(event);
    if (!list) return;
    this.handlers.set(event, list.filter((fn) => fn !== handler));
  }

  protected emit<E extends VatioEventName>(event: E, payload: EventPayloads[E]): void {
    (this.handlers.get(event) || []).forEach((fn) => {
      // One bad handler must not take down delivery to the others, or break
      // the socket loop that called us.
      try {
        fn(payload);
      } catch (error) {
        if (event !== "error") this.emit("error", error as Error);
        else if (typeof console !== "undefined") console.error("[vatio]", error);
      }
    });
  }
}

export interface RailsListEnvelope<T> {
  data?: T[];
}

export interface CableFrame {
  type?: "welcome" | "confirm_subscription" | "reject_subscription" | "ping" | "disconnect" | string;
  message?: CableEvent;
}

export interface CableEvent {
  type?: "typing_start" | "typing_stop" | "message" | "message_updated" | "feedback" | string;
  message?: VatioMessage;
  feedback?: WireFeedback;
}

interface ErrorBody {
  error?: string;
  error_description?: string;
}

export async function errorFrom(response: Response): Promise<VatioError> {
  let body: ErrorBody = {};
  try {
    body = await response.json();
  } catch (_) {
    /* not json */
  }
  const message = body.error_description || body.error || `request failed with ${response.status}`;
  const error = new VatioError(message, { code: body.error || "request_failed", status: response.status });

  // The one error worth a console line of its own: it is a setup mistake with
  // an exact fix, and it is invisible from the network tab alone.
  if (body.error === "origin_not_allowed" && typeof console !== "undefined") {
    console.error(`[vatio] ${message}`);
  }
  return error;
}

export const DEFAULT_BASE_URL = "https://vatio.ai";


const LEFTOVER = /^[\s\p{P}\p{S}]*$/u;

// The message's content without what its buttons and cards draw, for the
// text above them: a button's link (a link on a line of its own takes the
// line with it, one inside a sentence leaves its words), and the lines that
// name an option or a card. How Vatio takes them out of a WhatsApp message.
export function textWithoutButtons(message: Pick<VatioMessage, "content" | "buttons" | "cards">): string {
  const content = message.content ?? "";
  const buttons = message.buttons ?? [];
  const urls = buttons
    .filter((button) => button?.type === "url" && /^https?:\/\//i.test(button.url ?? ""))
    .map((button) => button.url!);
  const linked = urls.length ? urls.reduce(withoutLink, content) : content;
  const titles = new Set(
    [
      ...buttons.filter((button) => button?.type === "reply").map((button) => button.title),
      ...(message.cards ?? []).map((card) => card?.title)
    ]
      .filter((title): title is string => typeof title === "string" && title.trim() !== "")
      .map(plainLine)
  );
  if (!titles.size) return linked;
  return linked
    .split("\n")
    .filter((line) => !titles.has(plainLine(line)) || plainLine(line) === "")
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// A line as Vatio compares it with an option's title: without a list's mark
// ("1.", "-", "•", an emoji), bold or a closing period, in lower case.
const MARK = /^\s*(?:(?:[-*•·–—]|\d{1,2}[.)]|[a-z][.)])\s+|[\p{So}\uFE0F\u200D]+\s*)/iu;

function plainLine(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\*\*|__|`/g, "")
    .replace(MARK, "")
    .trim()
    .replace(/[\s.,;!]+$/, "")
    .replace(/ {2,}/g, " ")
    .toLowerCase();
}

function withoutLink(text: string, url: string): string {
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const markdown = new RegExp("\\[([^\\]\\n]*)\\]\\(" + escaped + "\\)");
  const lines = text.split("\n");
  const index = lines.findIndex((line) => markdown.test(line) || line.includes(url));
  if (index === -1) return text;

  const line = lines[index]!;
  let kept: string | null;
  if (markdown.test(line)) {
    kept = LEFTOVER.test(line.replace(markdown, "")) ? null : line.replace(markdown, (_whole, label: string) => label);
  } else {
    const rest = line.replace(new RegExp(escaped + "\\.?"), "");
    kept = LEFTOVER.test(rest) ? null : rest;
  }
  if (kept === null) lines.splice(index, 1);
  else lines[index] = kept;
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
}
