import { useTranslation } from "react-i18next";
import { Globe } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { SUPPORTED_LANGUAGES, setLanguage, type LanguageCode } from "@/i18n";

interface Props {
  collapsed?: boolean;
  className?: string;
}

export function LanguageSwitcher({ collapsed, className }: Props) {
  const { t, i18n } = useTranslation();
  const current = SUPPORTED_LANGUAGES.find((l) => l.code === i18n.language) ?? SUPPORTED_LANGUAGES[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={
          (className ?? "") +
          " flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent transition-colors"
        }
        title={t("common.language")}
      >
        <Globe className="h-4 w-4 flex-shrink-0" />
        {!collapsed && <span className="truncate">{current.nativeLabel}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>{t("common.selectLanguage")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {SUPPORTED_LANGUAGES.map((lang) => (
          <DropdownMenuItem
            key={lang.code}
            onSelect={() => setLanguage(lang.code as LanguageCode)}
            className={i18n.language === lang.code ? "font-semibold" : ""}
          >
            <span className="flex-1">{lang.nativeLabel}</span>
            {i18n.language === lang.code && <span className="text-primary">✓</span>}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
