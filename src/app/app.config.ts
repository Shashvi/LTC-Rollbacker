import {
  APP_INITIALIZER,
  ApplicationConfig,
  inject,
  provideZonelessChangeDetection,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideAngularQuery, QueryClient } from '@tanstack/angular-query-experimental';

import { NetworkQueryService } from './core/services/network-query.service';

// ─── QueryClient ─────────────────────────────────────────────────────────────

function buildQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime:            30_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect:   true,
        // Retry with exponential back-off; TanStack applies per-query overrides on top
        retry:      2,
        retryDelay: (attempt: number) => Math.min(1_000 * 2 ** attempt, 30_000),
      },
    },
  });
}

// ─── Eager network boot ───────────────────────────────────────────────────────
// NetworkQueryService is `providedIn: root` (lazy by default).
// Injecting it via APP_INITIALIZER forces instantiation at startup so polling
// begins as soon as the wallet is ready, not on first UI component mount.

function provideNetworkBoot() {
  return {
    provide:  APP_INITIALIZER,
    useFactory: () => {
      const network = inject(NetworkQueryService);
      // Return a no-op factory; the side effect is instantiation + effect wiring
      return () => void network;
    },
    multi: true,
  };
}

// ─── App config ───────────────────────────────────────────────────────────────

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),

    // Fully zoneless — change detection is Signal-driven only
    provideZonelessChangeDetection(),

    // TanStack Query — shared QueryClient for the entire app
    provideAngularQuery(buildQueryClient()),

    // Boot the network polling layer immediately on app start
    provideNetworkBoot(),
  ],
};
