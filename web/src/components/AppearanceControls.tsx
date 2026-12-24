import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Languages, Monitor, Moon, Sun, SunMoon } from "lucide-react";
import { useTheme, type ThemeMode } from "../lib/hooks";
import { useI18n, type Lang } from "../lib/i18n";

const THEME_ICON: Record<ThemeMode, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };

/**
 * Global appearance control: Dark / Light / System theme and interface language.
 * Used in the app topbar, sidebar drawer, landing header and auth screens so every
 * surface can switch theme and language without hunting through settings.
 */
export default function AppearanceControls({ align = "right", showLabels = false }: { align?: "left" | "right"; showLabels?: boolean }) {
  const { theme, resolved, setTheme } = useTheme();
  const { lang, locale, locales, setLang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const ThemeIcon = THEME_ICON[theme] ?? SunMoon;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const themeOptions: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
    { value: "light", label: t("theme.light"), icon: Sun },
    { value: "dark", label: t("theme.dark"), icon: Moon },
    { value: "system", label: t("theme.system"), icon: Monitor },
  ];

  return (
    <div className="appearance-wrap" ref={ref}>
      <button
        ref={btnRef}
        type="button"
        className="appearance-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="appearance-menu"
        aria-label={`${t("common.theme")} & ${t("common.language")}: ${theme}, ${locale.englishLabel}`}
        onClick={() => setOpen((v) => !v)}
        title={`${t("common.theme")}: ${theme} · ${locale.label}`}
      >
        <ThemeIcon size={17} aria-hidden="true" />
        {showLabels ? (
          <>
            <span className="appearance-trigger-text">{t(`theme.${theme}`)}</span>
            <span className="appearance-sep" aria-hidden="true" />
            <span className="appearance-trigger-text">{locale.short}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </>
        ) : (
          <>
            <span className="appearance-trigger-code">{locale.short}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </>
        )}
      </button>
      {open && (
        <div
          id="appearance-menu"
          className={`appearance-menu${align === "left" ? " is-left" : ""}`}
          role="dialog"
          aria-label={`${t("common.theme")} & ${t("common.language")}`}
        >
          <div className="appearance-section">
            <span className="appearance-label" id="ap-theme-label">
              <SunMoon size={13} aria-hidden="true" /> {t("common.theme")}
            </span>
            <div className="appearance-options" role="radiogroup" aria-labelledby="ap-theme-label">
              {themeOptions.map((opt) => {
                const Icon = opt.icon;
                const active = theme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`appearance-option${active ? " is-active" : ""}`}
                    onClick={() => setTheme(opt.value)}
                  >
                    <Icon size={14} aria-hidden="true" />
                    <span>{opt.label}</span>
                    {active && <Check size={13} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <p className="appearance-hint">
              {theme === "system" ? `Currently ${resolved === "dark" ? t("theme.dark") : t("theme.light")}` : null}
            </p>
          </div>
          <div className="appearance-section">
            <span className="appearance-label" id="ap-lang-label">
              <Languages size={13} aria-hidden="true" /> {t("common.language")}
            </span>
            <div className="appearance-options" role="radiogroup" aria-labelledby="ap-lang-label">
              {locales.map((l) => {
                const active = lang === l.code;
                return (
                  <button
                    key={l.code}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={!l.ready}
                    title={l.ready ? l.englishLabel : `${l.englishLabel} — translation in preparation`}
                    className={`appearance-option${active ? " is-active" : ""}`}
                    onClick={() => setLang(l.code as Lang)}
                  >
                    <span className="appearance-option-short" aria-hidden="true">{l.short}</span>
                    <span>
                      {l.label}
                      {!l.ready && <small className="appearance-soon"> · soon</small>}
                    </span>
                    {active && <Check size={13} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
