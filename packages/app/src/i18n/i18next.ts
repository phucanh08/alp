import { createInstance, type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";
import { observeI18nInit } from "./init";
import type { SupportedLocale } from "./locales";
import { en } from "./resources/en";
import { utracodeEn, type UtracodeResources } from "./resources/utracode";

// English is the bundled fallback. Every other locale sits behind a literal dynamic
// import so web downloads only the selected locale chunk, while native keeps all of them
// inside the single offline bundle and evaluates a locale only when it is selected.
const localeLoaders: Record<Exclude<SupportedLocale, "en">, () => Promise<object>> = {
  ar: async () => (await import("./resources/ar")).ar,
  es: async () => (await import("./resources/es")).es,
  fr: async () => (await import("./resources/fr")).fr,
  ja: async () => (await import("./resources/ja")).ja,
  ko: async () => (await import("./resources/ko")).ko,
  "pt-BR": async () => (await import("./resources/pt-BR")).ptBR,
  ru: async () => (await import("./resources/ru")).ru,
  vi: async () => (await import("./resources/vi")).vi,
  "zh-CN": async () => (await import("./resources/zh-CN")).zhCN,
};

// UtraCode has its own namespace. Locales missing here read English through fallbackLng.
const utracodeLoaders: Partial<
  Record<Exclude<SupportedLocale, "en">, () => Promise<UtracodeResources>>
> = {
  vi: async () => (await import("./resources/utracode-vi")).utracodeVi,
};

const bundledTranslations: BackendModule = {
  type: "backend",
  init() {},
  // Two parameters make i18next treat the returned promise as the resource result.
  async read(language, namespace) {
    if (namespace === "utracode") {
      if (language === "en") return utracodeEn;
      const loadUtracode = utracodeLoaders[language as keyof typeof utracodeLoaders];
      return loadUtracode ? loadUtracode() : {};
    }
    if (language === "en") {
      return en;
    }
    const load = localeLoaders[language as keyof typeof localeLoaders];
    return load ? load() : undefined;
  },
};

const i18n = createInstance();

observeI18nInit(
  i18n
    .use(bundledTranslations)
    .use(initReactI18next)
    .init({
      compatibilityJSON: "v4",
      fallbackLng: "en",
      lng: "en",
      partialBundledLanguages: true,
      resources: {
        en: { translation: en, utracode: utracodeEn },
      },
      interpolation: {
        escapeValue: false,
      },
      react: {
        useSuspense: false,
      },
    }),
);

// The app loads a locale itself before selecting it. i18next remembers a failed backend read for
// the life of the page, so going through it would make one dropped download permanent. A bundle
// already in the store is never read through the backend. The backend still serves callers that
// select a language directly, such as tests.
export async function loadLocale(locale: SupportedLocale): Promise<void> {
  if (locale === "en" || i18n.hasResourceBundle(locale, "translation")) {
    return;
  }
  const [resources, utracode] = await Promise.all([
    localeLoaders[locale](),
    utracodeLoaders[locale]?.(),
  ]);
  i18n.addResourceBundle(locale, "translation", resources, true, true);
  if (utracode) {
    i18n.addResourceBundle(locale, "utracode", utracode, true, true);
  }
}

export { i18n };
