/* eslint-disable complexity, typescript-eslint/consistent-type-definitions, no-shadow, no-nested-ternary -- ported from the UtraCode plugin; kept structurally identical so the two stay easy to diff */
import { MODEL_FAMILIES, MODE_IDS as modeIds } from "../definitions.js";
import { WORKER_SELECTION as workerSelection } from "../prompts.js";

export interface AgentModelDefaults {
  provider?: "codex" | "claude";
  model?: string;
  effort?: string;
}

export function modelSelection(model?: string) {
  const qualified = model?.match(/^(codex|claude)\/(.+)$/);
  return qualified ? { provider: qualified[1], model: qualified[2] } : { model };
}

function modelProviderConflict({ provider, model }: { provider?: string; model?: string }) {
  const qualifiedProvider = modelSelection(model).provider;
  if (provider && qualifiedProvider && provider !== qualifiedProvider) {
    return `Provider "${provider}" mâu thuẫn với tiền tố "${qualifiedProvider}" của model "${model}".`;
  }
}

/** What the resolver needs from the host's provider catalog. */
export interface ListedModel {
  id: string;
  isDefault?: boolean | null;
  isSelectable?: boolean | null;
  legacy?: boolean;
  thinkingOptions?: { id: string; isDefault?: boolean | null }[] | null;
  defaultThinkingOptionId?: string | null;
  thinkingOptionIds?: string[];
}
export interface ModelCatalog {
  /** Throws when the host cannot list the provider's models. */
  listModels(provider: string): Promise<ListedModel[]>;
  /** Provider IDs the host reports as available; undefined when it cannot tell. */
  availableProviders(): Promise<ReadonlySet<string> | undefined>;
}

type Provider = keyof typeof modeIds;
type Mode = keyof typeof modeIds.codex;
type Selection = { provider: Provider; model: string; thinkingOptionId?: string };

const versionedIds = {
  codex: /^gpt-(?<version>\d+(?:\.\d+)*)-(?<family>[a-z]+)$/,
  claude: /^claude-(?<family>[a-z]+)-(?<version>\d+(?:-\d+)*)$/,
};
const versions = new Intl.Collator("en", { numeric: true });

function latestFamilyModel(provider: Provider, family: string, models: ListedModel[]) {
  let latest: ListedModel | undefined;
  let latestVersion = "";
  for (const entry of models) {
    if (entry.isSelectable === false || entry.legacy) continue;
    const parts = versionedIds[provider].exec(entry.id)?.groups;
    if (parts?.family !== family || !parts.version) continue;
    if (versions.compare(parts.version, latestVersion) > 0) {
      latest = entry;
      latestVersion = parts.version;
    }
  }
  return latest;
}

function effortsFor(model: ListedModel) {
  return model.thinkingOptionIds ?? model.thinkingOptions?.map(({ id }) => id) ?? [];
}

export function isModelLimitError(error?: string | null) {
  return /(?<![a-z0-9])(?:429|rate[\s_-]*limit(?:ed|s)?|quota|usage[\s_-]*limit|overloaded|too many requests|resource[\s_-]+exhausted)(?![a-z0-9])/i.test(
    error ?? "",
  );
}

function displayModel({ provider, model }: Pick<Selection, "provider" | "model">) {
  return `${provider}/${model}`;
}

async function providerProblems(catalog: ModelCatalog, disabled: ReadonlySet<string>) {
  // Missing data from the host is not evidence that a provider is unusable.
  const available = await catalog.availableProviders().catch(() => undefined);
  const problems = new Map<string, string>();
  if (available) {
    for (const provider of Object.keys(modeIds)) {
      if (!available.has(provider)) problems.set(provider, `provider ${provider} không khả dụng`);
    }
  }
  // Người dùng tạm tắt provider (D9): coi như không dùng được, nên cơ chế model dự phòng tự bỏ qua.
  for (const provider of disabled)
    problems.set(provider, `provider ${provider} đang tạm tắt trong cài đặt UtraCode`);
  return problems;
}

type ResolverConfig = {
  // Provider người dùng tạm tắt (D9). Đọc mỗi lần gọi để bật lại có hiệu lực ngay.
  disabledProviders?: () => Promise<readonly string[]> | readonly string[];
};

// Provider còn bật sau khi trừ danh sách tắt. Không bao giờ rỗng: tắt hết thì coi như không tắt gì.
export function enabledProviders(disabled: readonly string[] = []) {
  const all = Object.keys(modeIds);
  const enabled = all.filter((provider) => !disabled.includes(provider));
  return enabled.length ? enabled : all;
}

export function createWorkerModelResolver({ disabledProviders }: ResolverConfig = {}) {
  // Không bao giờ tắt hết: danh sách tắt phủ mọi provider bị bỏ qua để không khoá cả plugin.
  async function disabledSet() {
    let list: readonly string[] = [];
    try {
      list = (await disabledProviders?.()) ?? [];
    } catch {
      // Không đọc được cấu hình thì coi như không tắt gì.
    }
    const enabled = enabledProviders(list);
    return new Set(Object.keys(modeIds).filter((provider) => !enabled.includes(provider)));
  }

  async function chooseAlternative(
    catalog: ModelCatalog,
    current: Selection,
    mode: Mode,
    excludedProvider: string | undefined,
    problems: Map<string, string>,
    sameProviderOnly = false,
  ) {
    const other = current.provider === "codex" ? "claude" : "codex";
    for (const provider of (sameProviderOnly
      ? [current.provider]
      : [current.provider, other]) as Provider[]) {
      if (provider === excludedProvider || problems.has(provider)) continue;
      const models = await catalog.listModels(provider).catch(() => []);
      const choices = models.filter(
        (entry) =>
          entry.isSelectable !== false &&
          !entry.legacy &&
          (provider !== current.provider || entry.id !== current.model),
      );
      const model = choices.find((entry) => entry.isDefault) ?? choices[0];
      if (!model) continue;
      const efforts = effortsFor(model);
      const thinkingOptionId =
        [
          current.thinkingOptionId,
          model.thinkingOptions?.find((option) => option.isDefault)?.id,
          model.defaultThinkingOptionId,
          "medium",
        ].find((id) => id && efforts.includes(id)) ?? efforts[0];
      return { provider, model: model.id, thinkingOptionId, modeId: modeIds[provider][mode] };
    }
  }

  async function suggestAlternative(
    catalog: ModelCatalog,
    current: Selection,
    mode: Mode,
    excludedProvider?: string,
  ) {
    return chooseAlternative(
      catalog,
      current,
      mode,
      excludedProvider,
      await providerProblems(catalog, await disabledSet()),
    );
  }

  type ResolveOptions = {
    mode?: Mode;
    requireEffort?: boolean;
    defaults?: AgentModelDefaults;
    // Provider không được dùng. Bên gọi chọn rõ provider/model trùng provider này thì báo lỗi;
    // nếu không chọn rõ (dùng mặc định) thì tự chuyển sang provider còn lại, và chạy cùng provider
    // với `sameProvider: true` khi provider còn lại không khả dụng.
    excludedProvider?: string;
    // Model của bên tạo kết quả. Khi phải kiểm chứng cùng provider thì chọn model khác model này.
    excludedModel?: string;
  };
  type Internal = ResolveOptions & { disabled?: ReadonlySet<string> };

  async function resolveWorkerModel(
    catalog: ModelCatalog,
    provider?: string,
    model?: string,
    effort?: string,
    options: ResolveOptions = {},
  ) {
    const disabled = await disabledSet();
    const internal = { ...options, disabled };
    const first = await resolveExcluding(catalog, provider, model, effort, internal);
    const { excludedProvider, excludedModel } = options;
    const explicit = provider !== undefined || model !== undefined;
    const why = disabled.size
      ? "provider còn lại đang tạm tắt hoặc không khả dụng"
      : "provider còn lại không khả dụng";
    if (first.config && excludedProvider && first.config.provider === excludedProvider) {
      // Chỉ tới được đây khi bên gọi chọn rõ provider trùng và đó là provider duy nhất còn bật.
      if (excludedModel && first.config.model === excludedModel) {
        return {
          error: `Kiểm chứng cùng provider (${excludedProvider}) phải dùng model khác bên tạo kết quả. Chọn model khác "${excludedModel}" cho verifier.`,
        };
      }
      return {
        ...first,
        sameProvider: true,
        notice: [first.notice, `Kiểm chứng cùng provider (${excludedProvider}) vì ${why}.`]
          .filter(Boolean)
          .join(" "),
      };
    }
    if (!first.error || !excludedProvider || explicit) return first;
    // Không có lựa chọn rõ ràng và provider khác không dùng được: chạy cùng provider thay vì báo lỗi.
    const second = await resolveExcluding(catalog, provider, model, effort, {
      ...internal,
      excludedProvider: undefined,
    });
    if (!second.config) return first;
    if (second.config.provider !== excludedProvider) return second;
    let { config } = second;
    const notes = [
      second.notice,
      `Kiểm chứng cùng provider (${excludedProvider}) vì ${why}. ${first.error}`,
    ];
    // Chỉ khi provider còn lại bị người dùng tắt mới đòi model khác; provider hết quota giữ hành vi cũ.
    const otherDisabled = [...disabled].some((entry) => entry !== excludedProvider);
    if (excludedModel && otherDisabled && config.model === excludedModel) {
      // Cùng provider thì phải khác model để giữ chút độc lập.
      const problems = await providerProblems(catalog, disabled);
      const other = await chooseAlternative(
        catalog,
        config,
        options.mode ?? "auto",
        undefined,
        problems,
        true,
      );
      if (other) {
        notes.push(
          modelSwitchNotice(
            config,
            other,
            `kiểm chứng cùng provider cần model khác bên tạo kết quả (${excludedModel})`,
          ),
        );
        config = { ...other, thinkingOptionId: other.thinkingOptionId ?? config.thinkingOptionId };
      } else {
        notes.push(
          `Không có model khác của ${excludedProvider}, nên kiểm chứng dùng cùng model ${excludedModel}.`,
        );
      }
    }
    return { ...second, config, sameProvider: true, notice: notes.filter(Boolean).join(" ") };
  }

  async function resolveExcluding(
    catalog: ModelCatalog,
    provider?: string,
    model?: string,
    effort?: string,
    {
      mode = "auto",
      requireEffort = false,
      defaults,
      excludedProvider,
      disabled = new Set<string>(),
    }: Internal = {},
  ) {
    const conflict = modelProviderConflict({ provider, model });
    if (conflict) return { error: conflict };
    const requestedModel = modelSelection(model);
    const defaultModel = modelSelection(defaults?.model);
    const defaultProvider = defaults?.provider ?? defaultModel.provider;
    const explicitSelection = provider !== undefined || model !== undefined;
    provider ??= requestedModel.provider ?? defaultProvider;
    const useDefaults = provider === defaultProvider;
    const usesDefaultModel = !explicitSelection && !!defaultModel.model;
    model = requestedModel.model ?? (useDefaults ? defaultModel.model : undefined);
    effort ??= useDefaults ? defaults?.effort : undefined;
    if (!provider) {
      return {
        error: `Cần truyền provider và model. Chọn codex hoặc claude và dùng list_models để xem model và effort hợp lệ.\n\n${workerSelection}`,
      };
    }
    if (provider !== "codex" && provider !== "claude") {
      return {
        error: `Provider "${provider}" chưa được hỗ trợ. Provider hợp lệ gồm codex và claude. Dùng list_models để xem model và effort.`,
      };
    }
    if (explicitSelection && disabled.has(provider)) {
      const enabled = Object.keys(modeIds).filter((entry) => !disabled.has(entry));
      return {
        error: `Provider "${provider}" đang tạm tắt trong cài đặt UtraCode. Chọn provider khác (${enabled.join(", ")}). Dùng list_models với provider đó để xem model và effort.\n\n${workerSelection}`,
      };
    }
    if (!model)
      return {
        error: `Cần truyền model cho provider ${provider}. Dùng list_models để xem model và effort.\n\n${workerSelection}`,
      };
    if (provider === excludedProvider && !explicitSelection) {
      // Mặc định trùng provider bị loại: dùng model mặc định của provider còn lại (cùng cơ chế dự phòng của model mặc định).
      const problems = await providerProblems(catalog, disabled);
      const current: Selection = {
        provider,
        model,
        thinkingOptionId: effort ?? (requireEffort ? undefined : "medium"),
      };
      const config = await chooseAlternative(catalog, current, mode, excludedProvider, problems);
      if (config) {
        const reason = `verifier cần provider khác reviewer (${excludedProvider})`;
        return { config, usesDefaultModel, notice: modelSwitchNotice(current, config, reason) };
      }
      return {
        error: `Không có provider khác reviewer (${excludedProvider}) khả dụng cho verifier.`,
      };
    }
    // Provider chọn rõ trùng bên tạo kết quả chỉ được phép khi đó là provider duy nhất còn bật (bên gọi bọc thêm cảnh báo).
    const onlyProvider = Object.keys(modeIds).every(
      (entry) => entry === provider || disabled.has(entry),
    );
    if (provider === excludedProvider && !onlyProvider) {
      return {
        error: `Chọn provider khác reviewer cho verifier. Provider hiệu lực của cả hai là ${provider}.`,
      };
    }

    const current: Selection = {
      provider,
      model,
      thinkingOptionId: effort ?? (requireEffort ? undefined : "medium"),
    };
    const problems = usesDefaultModel
      ? await providerProblems(catalog, disabled)
      : new Map<string, string>();
    const providerProblem = problems.get(provider);
    let models: ListedModel[] = [];
    if (!providerProblem) {
      try {
        models = await catalog.listModels(provider);
      } catch (error) {
        return { error: `Không lấy được danh sách model của ${provider}. ${String(error)}` };
      }
    }
    const isFamily = MODEL_FAMILIES[provider].includes(model);
    const selected = isFamily
      ? latestFamilyModel(provider, model, models)
      : models.find((entry) => entry.id === model && entry.isSelectable !== false);
    if (!providerProblem && !selected && isFamily) {
      return {
        error: `Không có model khả dụng thuộc dòng "${model}" của ${provider}. Dùng list_models để chọn model khác.`,
      };
    }
    const reason = providerProblem ?? (!selected ? `Model "${model}" không hợp lệ.` : undefined);
    // A missing version is a pin, even when inherited from AGENT.md.
    const missingPin = !providerProblem && !selected && versionedIds[provider].test(model);
    if (usesDefaultModel && reason && !missingPin) {
      const config = await chooseAlternative(catalog, current, mode, excludedProvider, problems);
      if (config)
        return { config, usesDefaultModel, notice: modelSwitchNotice(current, config, reason) };
      const constraint = excludedProvider
        ? ` Verifier cần provider khác reviewer (${excludedProvider}).`
        : "";
      return { error: `${reason} Không tìm được model dự phòng.${constraint}` };
    }

    const { thinkingOptionId } = current;
    if (!selected || !thinkingOptionId || !effortsFor(selected).includes(thinkingOptionId)) {
      const error =
        reason ??
        (!thinkingOptionId
          ? `Cần truyền effort cho model "${model}".`
          : `Effort "${thinkingOptionId}" không hợp lệ cho model "${model}".`);
      const choices = models.map(
        (entry) => `- ${entry.id}: ${effortsFor(entry).join(", ") || "(không có effort)"}`,
      );
      return {
        error: [
          error,
          `Dùng list_models với provider "${provider}" để xem đầy đủ model và effort hợp lệ.`,
          ...(choices.length ? choices : ["(Không có model.)"]),
        ].join("\n"),
      };
    }
    return {
      config: { ...current, model: selected.id, thinkingOptionId, modeId: modeIds[provider][mode] },
      usesDefaultModel,
    };
  }

  return Object.assign(resolveWorkerModel, { suggestAlternative });
}

export function modelSwitchNotice(previous: Selection, next: Selection, reason: string) {
  return `Đã dùng ${displayModel(next)} thay cho ${displayModel(previous)} vì ${reason}`;
}
