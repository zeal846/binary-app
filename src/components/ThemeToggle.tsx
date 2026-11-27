import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";

/** Dark / light mode toggle. Client-only app: next-themes resolves the theme
 *  synchronously from storage, so no mounted-guard is needed. */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const dark = theme === "dark";

  return (
    <button
      type="button"
      onClick={() => setTheme(dark ? "light" : "dark")}
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
      className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-bold transition-colors hover:bg-accent"
    >
      {dark ? (
        <Sun className="size-4 text-amber-400" />
      ) : (
        <Moon className="size-4 text-indigo-400" />
      )}
      <span className="hidden sm:inline">{dark ? "Light" : "Dark"}</span>
    </button>
  );
}
