import { BOT_SPECIALTY_MAX_LENGTH, type BotProfile } from "@alp/protocol/bots";
import { validateBotIcon } from "./bot-icon";
import { validateBotName } from "./bot-name";

export type BotNameProblem = "empty" | "too-long" | "invalid";

export interface BotFormState {
  mode: "create" | "edit";
  /** The Bot being edited; null while creating. */
  botId: string | null;
  name: string;
  icon: string;
  specialty: string;
  /** Real paths of the projects the Bot looks after. */
  projects: readonly string[];
  provider: string | null;
  model: string | null;
  /** What the model trigger says. Captured when the user picks, never read back from a live list. */
  modelLabel: string | null;
  nameProblem: BotNameProblem | null;
  iconInvalid: boolean;
  specialtyTooLong: boolean;
  /** True when something differs from what the form opened with. */
  changed: boolean;
  canSubmit: boolean;
  isSubmitting: boolean;
  submitError: string | null;
}

export interface BotCreateRequest {
  name: string;
  icon?: string;
  specialty?: string;
  provider?: string | null;
  model?: string | null;
  projects?: string[];
}

export interface BotUpdateRequest {
  id: string;
  name?: string;
  /** null clears the icon. */
  icon?: string | null;
  specialty?: string;
  provider?: string | null;
  model?: string | null;
  projects?: string[];
}

export type BotFormSubmission =
  | { kind: "create"; request: BotCreateRequest }
  | { kind: "update"; request: BotUpdateRequest };

export type BotFormSeed = { mode: "create" } | { mode: "edit"; bot: BotProfile };

/**
 * One open Bot form. Construct it once per mount (`openBotForm`), render `getState()` and send
 * intent through the commands; `close()` ends it. It never reads a Bot from anywhere but its
 * seed, so editing one Bot cannot leak into another, and `botId` is what every save is sent to.
 */
export interface BotFormModel {
  getState(): BotFormState;
  subscribe(listener: () => void): () => void;
  setName(value: string): void;
  setIcon(value: string): void;
  setSpecialty(value: string): void;
  toggleProject(path: string): void;
  setModel(provider: string, model: string, label: string): void;
  clearModel(): void;
  /** Fills the seeded model's label once a catalog knows it; a model the user picked keeps its own. */
  applyModelLabel(label: string): void;
  /** The request for the current values, or null when there is nothing valid to send. */
  submission(): BotFormSubmission | null;
  beginSubmit(): boolean;
  finishSubmit(error: string | null): void;
  close(): void;
}

interface Values {
  name: string;
  icon: string;
  specialty: string;
  projects: string[];
  provider: string | null;
  model: string | null;
}

function sameProjects(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((path, index) => path === b[index]);
}

function nameProblemOf(raw: string): BotNameProblem | null {
  const result = validateBotName(raw);
  return result.ok ? null : result.reason;
}

function seedValues(seed: BotFormSeed): Values {
  if (seed.mode === "create") {
    return { name: "", icon: "", specialty: "", projects: [], provider: null, model: null };
  }
  const { bot } = seed;
  return {
    name: bot.name ?? "",
    icon: bot.icon ?? "",
    specialty: bot.specialty,
    projects: [...bot.projects],
    provider: bot.provider,
    model: bot.model,
  };
}

function seedModelLabel(values: Values): string | null {
  if (!values.provider) return null;
  return values.model ? `${values.provider} · ${values.model}` : values.provider;
}

export function openBotForm(seed: BotFormSeed): BotFormModel {
  const initial = seedValues(seed);
  const botId = seed.mode === "edit" ? seed.bot.id : null;
  let values: Values = { ...initial, projects: [...initial.projects] };
  let modelLabel = seedModelLabel(values);
  let modelPicked = false;
  let nameTouched = false;
  let isSubmitting = false;
  let submitError: string | null = null;
  let closed = false;
  let state: BotFormState;
  const listeners = new Set<() => void>();

  function changedFields() {
    return {
      name: values.name.trim() !== initial.name.trim(),
      icon: values.icon.trim() !== initial.icon.trim(),
      specialty: values.specialty.trim() !== initial.specialty.trim(),
      projects: !sameProjects(values.projects, initial.projects),
      model: values.provider !== initial.provider || values.model !== initial.model,
    };
  }

  function derive(): BotFormState {
    const changes = changedFields();
    const changed = Object.values(changes).some(Boolean);
    const rawProblem = nameProblemOf(values.name);
    // An unnamed Bot being edited keeps its empty name until the user types one.
    const nameMatters = seed.mode === "create" || changes.name;
    const nameProblem = nameMatters && (rawProblem !== "empty" || nameTouched) ? rawProblem : null;
    const nameBlocks = nameMatters && rawProblem !== null;
    const iconInvalid = values.icon.trim().length > 0 && !validateBotIcon(values.icon).ok;
    const specialtyTooLong = values.specialty.trim().length > BOT_SPECIALTY_MAX_LENGTH;
    const valid = !nameBlocks && !iconInvalid && !specialtyTooLong;
    return {
      mode: seed.mode,
      botId,
      name: values.name,
      icon: values.icon,
      specialty: values.specialty,
      projects: values.projects,
      provider: values.provider,
      model: values.model,
      modelLabel,
      nameProblem,
      iconInvalid,
      specialtyTooLong,
      changed,
      canSubmit: valid && !isSubmitting && (seed.mode === "create" || changed),
      isSubmitting,
      submitError,
    };
  }

  function publish() {
    if (closed) return;
    state = derive();
    for (const listener of listeners) listener();
  }

  state = derive();

  function edit(change: () => void) {
    if (closed || isSubmitting) return;
    change();
    submitError = null;
    publish();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setName: (value) =>
      edit(() => {
        values = { ...values, name: value };
        nameTouched = true;
      }),
    setIcon: (value) =>
      edit(() => {
        values = { ...values, icon: value };
      }),
    setSpecialty: (value) =>
      edit(() => {
        values = { ...values, specialty: value };
      }),
    toggleProject: (path) =>
      edit(() => {
        values = {
          ...values,
          projects: values.projects.includes(path)
            ? values.projects.filter((candidate) => candidate !== path)
            : [...values.projects, path],
        };
      }),
    setModel: (provider, model, label) =>
      edit(() => {
        values = { ...values, provider, model };
        modelLabel = label;
        modelPicked = true;
      }),
    clearModel: () =>
      edit(() => {
        values = { ...values, provider: null, model: null };
        modelLabel = null;
        modelPicked = true;
      }),
    applyModelLabel(label) {
      if (closed || modelPicked || !values.provider) return;
      modelLabel = label;
      publish();
    },
    submission() {
      if (closed || !state.canSubmit) return null;
      const name = validateBotName(values.name);
      const iconResult = values.icon.trim() ? validateBotIcon(values.icon) : null;
      const icon = iconResult?.ok ? iconResult.icon : "";
      const specialty = values.specialty.trim();
      if (seed.mode === "create") {
        const request: BotCreateRequest = {
          name: name.ok ? name.name : values.name,
          ...(icon ? { icon } : {}),
          ...(specialty ? { specialty } : {}),
          ...(values.provider ? { provider: values.provider } : {}),
          ...(values.model ? { model: values.model } : {}),
          ...(values.projects.length > 0 ? { projects: [...values.projects] } : {}),
        };
        return { kind: "create", request };
      }
      const changes = changedFields();
      const request: BotUpdateRequest = { id: seed.bot.id };
      if (changes.name && name.ok) request.name = name.name;
      if (changes.icon) request.icon = icon.length > 0 ? icon : null;
      if (changes.specialty) request.specialty = specialty;
      if (changes.projects) request.projects = [...values.projects];
      if (changes.model) {
        request.provider = values.provider;
        request.model = values.model;
      }
      return { kind: "update", request };
    },
    beginSubmit() {
      if (closed || !state.canSubmit) return false;
      isSubmitting = true;
      submitError = null;
      publish();
      return true;
    },
    finishSubmit(error) {
      isSubmitting = false;
      submitError = error;
      publish();
    },
    close() {
      closed = true;
      listeners.clear();
    },
  };
}
