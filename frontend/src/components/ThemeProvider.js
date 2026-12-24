"use client";

import { usePathname } from "next/navigation";
import { ThemeProvider as NextThemesProvider } from "next-themes";

// The login galaxy is light on black, so these pages are always dark. Forcing it
// here leaves the visitor's saved theme alone for the rest of the app.
const DARK_ONLY = ["/login", "/reset-password"];

export function ThemeProvider({ children }) {
  const pathname = usePathname();

  return (
    <NextThemesProvider
      attribute="data-theme"
      defaultTheme="dark"
      forcedTheme={DARK_ONLY.includes(pathname) ? "dark" : undefined}
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
