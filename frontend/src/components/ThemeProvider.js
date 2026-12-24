"use client";

import { usePathname } from "next/navigation";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { useAuth } from "@/hooks/useAuth";

// The login galaxy is light on black, so these pages are always dark. Forcing it
// here leaves the visitor's saved theme alone for the rest of the app.
const DARK_ONLY = ["/login", "/reset-password"];

export function ThemeProvider({ children }) {
  const pathname = usePathname();
  const { isAuthenticated, isLoading } = useAuth();
  // The signed-out home page has the same galaxy. Signed-out visitors have no
  // theme switch, so they stay dark throughout rather than flip to light when
  // their first question opens the conversation screen.
  const signedOut = !isLoading && !isAuthenticated;
  const forceDark = DARK_ONLY.includes(pathname) || signedOut;

  return (
    <NextThemesProvider
      attribute="data-theme"
      defaultTheme="dark"
      forcedTheme={forceDark ? "dark" : undefined}
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
