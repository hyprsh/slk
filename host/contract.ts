// What the host and the client say to each other. Both import this file, so it holds types only and imports nothing.

/** The body of `POST /api/signin`. The host answers 204 with the cookie, or 401 for a wrong token. */
export type SignIn = { token: string };

/** The answer of `GET /api/session` to a signed-in client. Anyone else gets 401. */
export type Session = { version: string };

/**
 * The answer of `POST /api/upload?thread=<id>&name=<name>`, whose body is a file for a prompt of
 * the thread: the id that `send` and `editFollowUp` name it by. A file the host does not take is answered 400 or 413
 * with the reason as text.
 */
export type Uploaded = { id: string };

/*
 * `POST /api/answer` is how the iOS app answers from a notification, where no page runs: its body is the arguments of
 * `decide` or of `answer` (`Calls`). The host answers 204, or 400 or 413 with the reason as text.
 *
 * `POST /api/live` is how the app gives a token of ActivityKit's, which it also gets in the background: `token` in hex
 * and `environment` as of `ApnsDevice`, and `thread` when it is of that thread's Live Activity, not the one that starts
 * them. Answered alike. `GET /api/live` has the ids of the threads that work or wait, as a JSON array: the app ends the
 * activities of the others.
 *
 * The other files of `/api/` are pictures, answered with `nosniff` and a sandbox, or 404 with the reason as text:
 * - `GET /api/attachment?thread=<id>&entry=<id>&image=<n>`: the `n`th picture, from 0, a prompt was sent with.
 * - `GET /api/file?thread=<id>&path=<path>`: a picture of the thread's folder (PNG, JPEG, GIF or WebP), which a reply
 *   shows: `path` is in the folder, or absolute; never one outside it, nor one of the data folder.
 */

/** A name plus one working folder. Two projects cannot share a name or a folder. */
export type Project = {
  id: string;
  name: string;
  /** The working folder, as a real path: new threads of the project start in it. */
  folder: string;
  /** Whether the folder is missing. The project's threads can still be read; a prompt in one of them is refused. */
  folderMissing: boolean;
  /** A deleted project is kept for its threads, which are archived. Its name and its folder are free again. */
  deleted: boolean;
  /**
   * The commands that run in the project's threads without asking: each was shown on a permission card and allowed
   * there with "Always allow". A command runs without asking only when it is one of these, letter for letter, without
   * the spaces around it.
   */
  allowed: string[];
  /** "Allow all": every command runs in the project's threads without asking. Files outside the folder still ask. */
  allowAll: boolean;
};

/** A model of a provider. */
export type Model = { provider: string; id: string };

/** How much a model thinks before it answers. */
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * A model that a thread can ask, as a list offers it: its name, the efforts it can be asked with, least first, and
 * whether it takes pictures (pi-ai's `input` has `"image"`). One that does not gets a placeholder in their place.
 */
export type ModelChoice = Model & { name: string; efforts: Effort[]; images: boolean };

/**
 * How a provider is connected: by a key stored in slk, by a sign-in to an account, or by a key in the environment that
 * slk started with, which is read when nothing is stored and which Settings cannot remove.
 */
type Connection = "key" | "sign-in" | "environment";

/**
 * A sign-in under way, as Settings shows it: the page to open (`url`) and what to do there, the code to enter on that
 * page (`code`, a device's sign-in), and whether the sign-in waits for what the page shows to be pasted back (`paste`:
 * an example of it, as the provider gives one), notes of the provider with their links, what it does now, why it
 * failed, and when it ends by itself, in milliseconds since 1970.
 */
export type SignInStep = {
  url: string | null;
  instructions: string;
  code: string | null;
  paste: string | null;
  notes: { text: string; url: string | null }[];
  progress: string | null;
  error: string | null;
  expires: number;
};

/**
 * A provider and how it is connected: `env` is the environment variable its key is read from when nothing is stored
 * ("" when there is none), `key` whether a key can be pasted, `signIn` its sign-in, with a warning to read before it
 * ("" when there is none) and whether it needs a client of the owner's own (Google's), `client` the id of that client
 * once it is given, `signingIn` the sign-in under way, and `offered` the ids of its models that are offered.
 */
export type ProviderState = {
  id: string;
  name: string;
  connection: Connection | null;
  env: string;
  key: boolean;
  signIn: { label: string; warning: string; client: boolean } | null;
  client: string | null;
  signingIn: SignInStep | null;
  offered: string[];
};

/**
 * What Settings show: the providers; the model and the effort of a new thread, which is the first offered model when
 * the chosen one is not offered (`null` when no provider is connected); and the model that writes the titles, which
 * is the cheapest of the default model's provider unless one was chosen (`titleAutomatic`); and the version of slk and
 * its data folder.
 */
export type Settings = {
  providers: ProviderState[];
  defaultModel: Model | null;
  effort: Effort;
  titleModel: Model | null;
  titleAutomatic: boolean;
  version: string;
  home: string;
};

/**
 * What a thread is doing: nothing, a reply, or nothing after a reply that was stopped or that failed. `waiting` while
 * its reply cannot go on without the user: `Thread.waitsFor` says for what. A waiting thread still works on whatever
 * does not wait, so it can be stopped and takes follow-ups as a working one does.
 */
export type ThreadState = "idle" | "working" | "waiting" | "stopped" | "failed";

/** What a thread waits for: a permission, an answer to a question, or both. */
export type WaitsFor = "permission" | "answer";

/**
 * Why a thread's last reply failed, in the words its error card has for it: the model could
 * not be reached, a rate limit, an overload, an error of the provider's own, a refusal, a prompt longer than the
 * model's context, a used-up quota or plan, no key for the provider (`no_key`) or one it rejected (`sign_in`), a
 * model that is gone, a host that stopped too often while the model answered (`interrupted`), or another error.
 */
export type FailureKind =
  | "unreachable"
  | "rate_limit"
  | "overloaded"
  | "server"
  | "refused"
  | "context"
  | "quota"
  | "no_key"
  | "sign_in"
  | "no_model"
  | "interrupted"
  | "other";

/**
 * Why a thread failed: the kind, the name of the thread's provider, and the environment variable that holds its key,
 * empty when slk reads none for it. The provider's own message is in the thread's view (`pi.live`), without secrets.
 */
export type Failure = { kind: FailureKind; provider: string; key: string };

/** The tools that can ask for a permission. */
export type PermissionTool = "bash" | "read" | "write" | "edit";

/**
 * What a permission asks for, as its card shows it and as the call runs once it is allowed: the entry `slk.permission`
 * of a thread, whose id names the permission. An approval holds for exactly this.
 */
export type PermissionAsk = {
  /** The id of the tool call, as the model wrote it. */
  call: string;
  tool: PermissionTool;
  /** Of `bash`: the command, whole. */
  command?: string;
  /** Of `bash`: what the model says the command does and why. The model's claim: empty when it gave none. */
  description?: string;
  /** Of `read`, `write` and `edit`: the file, as the real path that the call's own path leads to. */
  path?: string;
  /** Of `write` and `edit`: what the call would change in the file, as it was when the permission was asked. */
  change?: FileChange;
};

/**
 * What a `write` or an `edit` would change in a file, worked out on the host when the
 * permission is asked, from the arguments that the approval binds and the file as it is then.
 */
export type FileChange = {
  /** Whether there was something at the path: a write replaces it. */
  exists: boolean;
  /** The size in bytes of the content a write gives, or of the file an edit changes. */
  size: number;
  /**
   * The change in the unified format, without the lines that name the file, as pi-durable's `edit` makes one: from the
   * file to what the call makes of it, all added lines for a new file. Of a call that `problem` stops, what it gives on
   * its own: a write's content, each replacement of an edit. Empty when `hidden` says why it is not shown.
   */
  patch: string;
  /**
   * Why the change is not shown: the file or the content is binary (holds a zero byte, or the file is not UTF-8), or the change adds and removes
   * more than 1,000 lines, or its patch is more than 50,000 bytes, or the file is more than 10 MB. Empty when it is shown.
   */
  hidden: "" | "binary" | "large";
  /** Why the call would fail on the file as it was: an edit that does not apply, a path that is not a file. Or empty. */
  problem: string;
};

/** Why a change is not shown: a binary file, or one too large to compare. Empty when it is shown. */
export type Hidden = "" | "binary" | "large";

/**
 * What a `write` or an `edit` changed, in the `details` of its result (the entry `pi.tool-result` of a thread), which
 * the host adds. A reply's changes are the results of its calls of the two that did not fail:
 * the inline card lists their files with these counts, and costs no git.
 */
type ChangeDetails = {
  /**
   * The file, by the real path the call's path led to: from the thread's folder when it is in it (`src/a.ts`), and
   * absolute when it is outside (a permission allowed it). Two spellings of one path are one file.
   */
  file: string;
  /** The lines the call added and removed. `null` when they were not counted: binary, or too large to compare. */
  added: number | null;
  removed: number | null;
};

/**
 * The `details` of a `write`'s result: whether it created the file (else it replaced what was there), and its change,
 * worked out as it wrote, like host/change.ts does for a permission's card: from what the file held to what was written,
 * in the unified format without the lines that name the file. Empty when `hidden` says why, or when the write left
 * the file as it was. A new file's lines are counted whatever their number.
 */
export type WriteDetails = ChangeDetails & { created: boolean; patch: string; hidden: Hidden };

/**
 * The `details` of an `edit`'s result: pi-durable's (`patch`, with the lines that name the file, whole; `diff`, its
 * own form, and the first changed line) and the counts of its `patch`, never `null`.
 */
export type EditDetails = ChangeDetails & { patch: string; diff: string; firstChangedLine?: number };

/** The `details` that the result of a `read` gets on its way to a client, in place of the text: how many lines it has. */
export type ReadDetails = { lines: number };

/**
 * A file of a thread marked reviewed, or no longer (`reviewed: false`): the entry `slk.reviewed`. `path` is the
 * file as `ChangeDetails.file` names it, and `change` the id of the entry of the change it was marked at, the result
 * of the last write or edit of the file the client had. The newest mark of a file holds. A file is reviewed while
 * that mark says so and its last change is still `change`: a later change makes it unreviewed, without a mark.
 */
export type Reviewed = { path: string; change: number; reviewed: boolean };

/**
 * A box of a reply's task list ticked, or no longer: the entry `slk.ticked`, which the model
 * never gets. `reply` is the id of the reply's prompt entry, and `box` the box's place among the reply's boxes as the
 * client draws them, from 0. The newest entry of a box holds.
 */
export type Ticked = { reply: number; box: number; ticked: boolean };

/** How a file of a folder changed since the last commit: it is new (or not tracked), changed, or gone. */
export type FileStatus = "added" | "modified" | "deleted";

/**
 * A changed file of a thread's folder, as the Changes tab lists it: its path from the folder, how it changed, its
 * size in bytes now (of the last commit's for a deleted file), and the lines added and removed. `null` counts when they
 * were not counted: `hidden` says why (binary; `large`: over 1 MB, or more than 1,000 lines changed), or it is empty
 * when the list ran out of time or of what it reads; the file's own diff (`changesFile`) shows them then.
 */
export type ChangedFile = {
  path: string;
  status: FileStatus;
  size: number;
  added: number | null;
  removed: number | null;
  hidden: Hidden;
};

/**
 * The changes of a thread's folder. In a repository of git's (`git`): what the folder
 * holds that the last commit does not, untracked files that are not ignored included, with the branch (`null` when it
 * is on none). In no repository: the thread's own writes and edits of the folder's files. At most 1,000 files, sorted
 * by path, and `more` when there are more.
 */
export type FolderChanges = { git: boolean; branch: string | null; files: ChangedFile[]; more: boolean };

/**
 * One changed file of a thread's folder, whole: its change in the unified format without the lines that name the file,
 * from the last commit to what is there now; without git, the thread's changes of it one after the other, each with
 * the lines of the file as it was then. Empty when `hidden` says why.
 */
export type FileDiff = { path: string; status: FileStatus; size: number; patch: string; hidden: Hidden };

/**
 * What the user answers a permission with: this once, from now on for this exact command in this project (`bash`
 * alone), or not at all.
 */
export type Decision = "once" | "always" | "decline";

/** How a permission was decided: the entry `slk.decision` of a thread. `permission` is the id of the entry that asked. */
export type PermissionDecision = { permission: number; decision: Decision };

/** An option of a question: a few words, and a line that says more, empty when the model gave none. */
export type QuestionOption = { title: string; description: string };

/**
 * A question of the agent's (the tool `ask_user`), as its card shows it and as the model asked it: the entry
 * `slk.question` of a thread, whose id names the question.
 */
export type QuestionAsk = {
  /** The id of the tool call, as the model wrote it. */
  call: string;
  question: string;
  /** Two to six. */
  options: QuestionOption[];
};

/**
 * How a question was answered: the entry `slk.answer` of a thread. `question` is the id of the entry that asked. Either
 * `option`, the place of the chosen option among the question's, from 0, or `text`, the user's own words.
 */
export type QuestionAnswer = { question: number; option: number | null; text: string | null };

/**
 * That the user stopped a reply (the entry `slk.stopped` of a thread) or resumed it (`slk.resumed`), also with a changed
 * answer in a new thread, and `at` what time, in milliseconds since 1970.
 */
export type Stopped = { at: number };
export type Resumed = Stopped;

/**
 * A prompt that names something the model gets more of: the entry `slk.prompt` of a thread, in
 * place of pi-durable's `pi.user`, and the `entry` of its item in the queue (`pi.inbox`) while it waits there. `text` is
 * the prompt as the user typed it, which the transcript and the queue show; the entry's model message is what the
 * model got. What a prompt names, in its raw text:
 * - `/name` as its first word: a command (`<data>/commands/name.md`), else a skill. Anywhere else it is text.
 * - `@path`, or `@"a path"` for one with spaces, after a space or at the start: a file, by its path in the thread's
 *   folder, or absolute, or from `~`.
 * - `@thread:<id>`: a thread.
 * A name that leads to nothing stays text. A prompt that names nothing is a `pi.user` entry, as before.
 * A prompt sent with `attachments` is an `slk.prompt` too, whatever it names: its model message
 * has a block of text for each file after the prompt's text, then each picture, in the order of `attachments`.
 */
export type Prompt = { text: string; attachments?: Attachment[] };

/** A file a prompt was sent with, by the name it had on the device: a picture, or a file passed by its text. */
export type Attachment = { name: string; kind: "image" | "file" };

/** A command or a skill, as completion lists it: its name, and its description on one line, at most 100 characters. */
export type Named = { name: string; description: string };

/** The files of a folder that completion offers: paths relative to it, at most 50, and `more` when more match. */
export type FileList = { files: string[]; more: boolean };

/**
 * A worktree that a new thread can have: its branch, its folder, and the branch whose last commit it starts from (`null`
 * when the project's folder is on none). `null` in place of it: the project's folder is in no commit of a repository, or
 * in one that slk makes none of (host/worktrees.ts), such as a linked worktree or a submodule.
 */
export type NewWorktree = { branch: string; folder: string; from: string | null };

/**
 * An open issue of a project's repository on GitHub. Others may have written all of its texts, which are Markdown where
 * they are a `body`. Times are ISO times. A text that was cut ends in `…`.
 */
export type Issue = {
  number: number;
  title: string;
  url: string;
  updatedAt: string;
  /** The GitHub name of who opened it. */
  author: string;
  /** At most 10,000 characters. */
  body: string;
  labels: string[];
  /** GitHub names. */
  assignees: string[];
  /** The open issues that block it, as GitHub has them (not what a text says), also of other repositories. */
  blockedBy: { number: number; title: string; url: string }[];
  /** The pull requests that close it once they are merged. */
  pulls: { number: number; url: string }[];
  /** How many comments it has, and the newest 10, oldest first, each at most 4,000 characters. */
  commented: number;
  comments: { author: string; at: string; body: string }[];
};

/** One conversation with the agent, as a row of a list shows it. */
export type Thread = {
  id: string;
  /** The id of its project. */
  project: string;
  /** The folder it works in: its project's when the thread was created, or that of its own worktree. */
  folder: string;
  /** Empty until the first prompt, then that prompt shortened, until a model or the user writes a title. */
  title: string;
  model: Model;
  effort: Effort;
  state: ThreadState;
  /** What a thread in the state `waiting` waits for. Empty in every other state. */
  waitsFor: WaitsFor[];
  /** Why a thread in the state `failed` failed. Nothing in every other state. */
  failure: Failure | null;
  /** When a prompt was last sent or a reply last ended, in milliseconds since 1970; before that, when it was created. */
  activity: number;
  /** The last line of the last reply, shortened. Empty before the first reply. */
  lastLine: string;
  /** Set when a reply finishes, cleared when the thread is marked read. */
  unread: boolean;
  /** A pinned thread stays at the top of its list. */
  pinned: boolean;
  /** An archived thread is in no list but the archive. */
  archived: boolean;
  /**
   * The GitHub issues that its first prompt names, by number, at most 10: those whose links are in it, or without a
   * link, each `#44`. An `Issue` with such a number is what the thread works on, or worked on.
   */
  issues: number[];
};

/**
 * A device's push subscription, which the host sends a notification to when a thread starts needing its user: the
 * address and the keys its browser gives (`PushSubscription.toJSON()`), the origin the device uses slk at, which a
 * notification opens the thread at, and a short name of the kind of device, which browsers do not tell more of.
 */
export type PushDevice = { endpoint: string; p256dh: string; auth: string; origin: string; device: string };

/**
 * A device of the slk app on iOS, which the host sends notifications to by APNs: its device token, in hex, and the
 * environment of APNs that the app's build was signed for (docs/architecture.md).
 */
export type ApnsDevice = { token: string; environment: "sandbox" | "production" };

// The WebSocket at `/api/ws`: one for each client, with JSON text messages. The client says hello and gets the lists;
// after that it sends requests, and the host answers each one and sends the changes.

/**
 * What a client asks of the host, by method: the arguments and the result. The host checks every argument before it
 * acts, and answers a request it refuses with the reason.
 */
export type Calls = {
  createProject: { args: { name: string; folder: string }; result: Project };
  /**
   * Renames the project, changes its folder, turns "Allow all" on or off, or takes commands out of those that run
   * without asking (`disallow`, each as the project lists it). A command gets into that list by `decide` alone.
   */
  updateProject: {
    args: { id: string; name?: string; folder?: string; allowAll?: boolean; disallow?: string[] };
    result: Project;
  };
  deleteProject: { args: { id: string }; result: null };
  /**
   * With `worktree`, the first prompt, the thread works in a fresh worktree named after it (`worktree` below), and not in
   * the project's folder. The answer comes once its files are there. When it cannot be made there is no thread.
   * `key` is the client's own name for this thread: the host creates one under a key while it runs, and answers every
   * later one as it did the first, so a client whose answer was lost can ask again.
   */
  createThread: {
    args: { project: string; model: Model; effort: Effort; worktree?: string; key?: string };
    result: Thread;
  };
  /** The worktree that a new thread of the project would get for `prompt`; `null` when there can be none. */
  worktree: { args: { project: string; prompt: string }; result: NewWorktree | null };
  /** The open issues of the project's repository on GitHub, the newest first, at most 100. */
  issues: { args: { project: string }; result: Issue[] };
  /**
   * Changes a thread's row. A `model` or an `effort` is what the thread's next request asks with: the model must be one
   * of the host's, and the effort one of that model's.
   */
  updateThread: {
    args: {
      id: string;
      title?: string;
      pinned?: boolean;
      archived?: boolean;
      unread?: boolean;
      model?: Model;
      effort?: Effort;
    };
    result: Thread;
  };
  /**
   * Sends a prompt. The answer comes once it is stored; the reply comes as changes of the thread. While the thread
   * works, the prompt is a follow-up: it waits in the thread's queue, which the thread's view holds (`pi.inbox`).
   * `key` is the client's own name for this prompt: the host takes one prompt of a thread under a key, and answers
   * every later one as it did the first, so a prompt whose answer was lost can be sent again.
   */
  send: { args: { thread: string; prompt: string; attachments?: string[]; key?: string }; result: null };
  /** Whether the host took a prompt of the thread under `key`, as a client asks whose connection was lost meanwhile. */
  sent: { args: { thread: string; key: string }; result: boolean };
  /**
   * Replaces the text of a follow-up that waits in the queue. `id` is the follow-up's in the view. It keeps what it was
   * sent with, and `attachments` are added to that.
   */
  editFollowUp: { args: { thread: string; id: number; prompt: string; attachments?: string[] }; result: null };
  /** Takes a follow-up out of the queue. */
  removeFollowUp: { args: { thread: string; id: number }; result: null };
  /** Hands every queued follow-up to the work that is under way, which takes them in at its next step. */
  sendFollowUps: { args: { thread: string }; result: null };
  /**
   * Stops the thread's work. What there is of the reply stays, and the follow-ups stay queued. A permission that
   * waits is declined by it.
   */
  stop: { args: { thread: string }; result: null };
  /**
   * Goes on with the thread's last reply, which was stopped or failed, without a prompt: Resume and Retry. The
   * follow-ups wait until it has ended. Refused while the thread works, and when its last reply was neither.
   */
  resume: { args: { thread: string }; result: null };
  /**
   * Answers a permission that waits in the thread: `permission` is the id of the entry that asks. Refused for one that
   * does not wait there, or no longer.
   */
  decide: { args: { thread: string; permission: number; decision: Decision }; result: null };
  /**
   * Answers a question that waits in the thread: `question` is the id of the entry that asks, and the answer is one of
   * its options, by its place among them from 0, or the user's own words, as long as a prompt may be. Refused for a
   * question that does not wait there, or no longer, and for an option it does not have.
   */
  answer: { args: { thread: string; question: number; option?: number; text?: string }; result: null };
  /**
   * Changes the answer of a question that was answered: in a new thread, the result, which has the thread up to that
   * question, works in the same folder and goes on from the new answer. It has a second `slk.answer` for the question,
   * which counts. The old thread stays, and is stopped when it works. The folder stays as it is: what was done there
   * after the old answer is still in it, which the model is told. Refused for a question that was not answered.
   */
  changeAnswer: { args: { thread: string; question: number; option?: number; text?: string }; result: Thread };
  /**
   * Opens a thread: the result is its view, and from then on the host sends every change of it as `ops`, until the
   * client closes the thread or the socket. `from` is the id of the first entry the view starts with: a client that
   * connects again gives the id after the newest entry it has, and gets what it missed and not the whole thread.
   */
  open: { args: { thread: string; from?: number }; result: View };
  close: { args: { thread: string }; result: null };
  /** Answers at once: a client asks to learn whether its connection still works (web/sync.ts). */
  ping: { args: Record<string, never>; result: null };
  /**
   * The host's public key for push (VAPID, RFC 8292), which a browser subscribes with. Made on the first ask, and kept.
   */
  pushKey: { args: Record<string, never>; result: string };
  /**
   * Has the host send this device push notifications. Refused for an address that is not of a push service slk
   * sends to. A subscription the host has already is kept with its history.
   */
  subscribePush: { args: PushDevice; result: null };
  /** Has the host stop sending to the subscription at `endpoint`. */
  unsubscribePush: { args: { endpoint: string }; result: null };
  /** Has the host send this device of the slk app notifications by APNs. A device the host has already is kept. */
  subscribeApns: { args: ApnsDevice; result: null };
  /**
   * Stores a key for a provider, once the provider has answered a request made with it. A key it refuses is not
   * stored, and the error is the provider's message, without the key.
   */
  saveKey: { args: { provider: string; key: string }; result: null };
  /**
   * Stores the sign-in client of the owner's own that a provider needs (Google's): its id and its secret. Both empty
   * forget it.
   */
  saveClient: { args: { provider: string; id: string; secret: string }; result: null };
  /** Forgets a provider's stored key or sign-in, and ends a sign-in of it that is under way. */
  disconnect: { args: { provider: string }; result: null };
  /** Starts a provider's sign-in, in place of one under way. Its steps come in the settings. */
  signIn: { args: { provider: string }; result: null };
  /**
   * Gives a sign-in what its page showed: a code, or the address the page sent the browser to. Answered once the
   * sign-in has ended, with why it failed.
   */
  signInCode: { args: { provider: string; code: string }; result: null };
  /** Ends a provider's sign-in under way, or takes away one that failed. */
  cancelSignIn: { args: { provider: string }; result: null };
  /**
   * Changes Settings: the model and the effort of new threads, the model of the titles (`null`: chosen by slk), and
   * which models of a provider are offered (`null`: the usual ones). A model must be offered.
   */
  updateSettings: {
    args: {
      defaultModel?: Model;
      effort?: Effort;
      titleModel?: Model | null;
      offered?: { provider: string; models: string[] | null };
    };
    result: null;
  };
  /** Every model of a provider, offered or not, by id and name. */
  providerModels: { args: { provider: string }; result: { id: string; name: string }[] };
  /**
   * For completion after `@`: the files of a thread's folder, or of a project's for its thread that is not started yet
   * (one of the two), whose path holds `query`, without what `.gitignore` leaves out. Threads are in the lists.
   */
  files: { args: { thread?: string; project?: string; query: string }; result: FileList };
  /**
   * For completion after `/`: the user's commands, and the skills of a thread's folder or of a project's (one of the
   * two), each by name.
   */
  commands: { args: { thread?: string; project?: string }; result: { commands: Named[]; skills: Named[] } };
  /**
   * The changes of a thread's folder, for the Changes tab: the files and their counts, without their diffs. Asked when
   * the tab opens, after `changed` names the folder, and when the page becomes visible.
   */
  changes: { args: { thread: string }; result: FolderChanges };
  /** One file of what `changes` lists, with its diff: asked when it is opened. Refused for a file without a change. */
  changesFile: { args: { thread: string; path: string }; result: FileDiff };
  /** The branch of a thread's folder, for the inline card: `null` when it is in no repository of git's or on no branch. */
  branch: { args: { thread: string }; result: string | null };
  /**
   * Marks a file of the thread reviewed, or no longer: `path` as `ChangeDetails.file` names it, and `change` the id of
   * the entry of the result of its last write or edit that the client has. Refused unless that entry is a write or an
   * edit of this file in this thread that did not fail.
   */
  review: { args: { thread: string; path: string; change: number; reviewed: boolean }; result: null };
  /**
   * Ticks a box of a reply's task list, or unticks it (`Ticked`). Refused unless `reply` is a prompt of this thread
   * whose reply is not being written.
   */
  tick: { args: { thread: string; reply: number; box: number; ticked: boolean }; result: null };
  /**
   * Which of `paths`, as a reply names them, are files of the thread's folder, judged as a tool's path: at most 200
   * paths. A reply's references.
   */
  paths: { args: { thread: string; paths: string[] }; result: string[] };
  /** The entries of a thread with ids from `minEntryId` to `maxEntryId`, at most `limit` of them, in `order`. */
  entries: {
    args: {
      thread: string;
      minEntryId?: number;
      maxEntryId?: number;
      order: "ascending" | "descending";
      limit: number;
    };
    result: Entries;
  };
};
export type Method = keyof Calls;

/**
 * A thread's view as pi-durable makes it: a window of its newest entries, and the documents of its conversation, which
 * hold the reply that is being written. Its shape is pi-durable's `ConversationView`, which this file does not import:
 * host/engine.ts makes it and web/sync.ts reads it.
 */
type View = unknown;

/** A page of a thread's entries as pi-durable makes it, with `next` when there are more: also within `limit` (#49). */
type Entries = { items: unknown[]; next?: unknown };

/** What a client sends. */
export type ClientMessage =
  /** First, once: the build of the client, which its page names. */
  | { type: "hello"; build: string }
  /**
   * After the hello, and again whenever it changes: the thread the page shows, if any, and whether the page is visible.
   * No push is sent for a thread that a visible page shows.
   */
  | { type: "presence"; thread: string | null; visible: boolean }
  /** `id` is the client's own number for the request, which the answer carries. */
  | { [M in Method]: { type: "request"; id: number; method: M; args: Calls[M]["args"] } }[Method];

/** What the host sends. */
export type HostMessage =
  /** In place of everything else, to a client of another build than the host's, which is `build`: the page reloads. */
  | { type: "stale"; build: string }
  /**
   * After the hello, before the lists, and again whenever they change: the models offered of the providers that are
   * connected, in the order a list offers them.
   */
  | { type: "models"; models: ModelChoice[] }
  /**
   * After the models and before the lists, and again to every client with the models after every change of them: the
   * providers and Settings' choices. Nothing of a key or a token is in it.
   */
  | { type: "settings"; settings: Settings }
  /**
   * After the hello, and again after every change of a project or of a thread's row: every project, the deleted ones
   * too, by name, and every thread: those that are not archived, then the archive, each with the pinned ones first and
   * then by last activity. A change that a request made is in the lists the client has when the answer arrives.
   */
  | { type: "lists"; projects: Project[]; threads: Thread[] }
  /** The result of the request `id`: `Calls[method]["result"]`. */
  | { type: "answer"; id: number; result: unknown }
  /** Why the request `id` was refused or failed; without an id, why a message was not taken as a request at all. */
  | { type: "error"; id?: number; error: string }
  /**
   * After a `write`, an `edit` or a command of a thread that works in `folder` has ended, and after anything else
   * changed in it while a client has a thread of it open, to every client: what the folder holds may have changed, and
   * a Changes tab of it asks for `changes` again.
   */
  | { type: "changed"; folder: string }
  /**
   * A change of an open thread: chord's operations in its compact wire form, which turn the view the client has into
   * the next one. They count from the view that the `open` answered with, so a client applies all of them in order.
   */
  | { type: "ops"; thread: string; ops: readonly unknown[] };
