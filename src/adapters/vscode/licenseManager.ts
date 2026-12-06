// ============================================================================
// Orchid — Commercial License & Trial Manager
// ============================================================================
// Manages Free / 14-day Trial / Pro License state cleanly using VS Code
// SecretStorage + globalState with offline grace caching and pluggable
// LemonSqueezy / Gumroad / Custom REST verification.
// ============================================================================

import * as vscode from 'vscode';
import * as os from 'os';
import { OrchidConfig } from '../../core/config/orchidConfig';

const LICENSE_SECRET_KEY = 'orchid.license.key';
const TRIAL_STARTED_KEY = 'orchid.license.trialStartedAt';
const LICENSE_CACHE_KEY = 'orchid.license.cache';

const TRIAL_DURATION_MS = 14 * 24 * 60 * 60 * 1000;
const OFFLINE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

export type LicenseTier = 'pro' | 'trial' | 'free';

interface CachedValidation {
  valid: boolean;
  verifiedAt: number;
  provider: string;
  keyPreview: string;
}

export interface LicenseStatus {
  tier: LicenseTier;
  isProActive: boolean;
  trialDaysRemaining: number;
  keyPreview?: string;
  verifiedAt?: number;
}

export class LicenseManager {
  private readonly _onDidChange = new vscode.EventEmitter<LicenseStatus>();
  readonly onDidChange = this._onDidChange.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    if (!this.context.globalState.get<number>(TRIAL_STARTED_KEY)) {
      void this.context.globalState.update(TRIAL_STARTED_KEY, Date.now());
    }
    this.context.subscriptions.push(this._onDidChange);
  }

  getStatus(): LicenseStatus {
    const cached = this.context.globalState.get<CachedValidation>(LICENSE_CACHE_KEY);
    if (cached && cached.valid && Date.now() - cached.verifiedAt <= OFFLINE_GRACE_MS) {
      return {
        tier: 'pro',
        isProActive: true,
        trialDaysRemaining: 0,
        keyPreview: cached.keyPreview,
        verifiedAt: cached.verifiedAt,
      };
    }

    const trialStart =
      this.context.globalState.get<number>(TRIAL_STARTED_KEY) ?? Date.now();
    const elapsed = Math.max(0, Date.now() - trialStart);
    const remainingMs = Math.max(0, TRIAL_DURATION_MS - elapsed);
    const trialDaysRemaining = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));

    if (remainingMs > 0) {
      return {
        tier: 'trial',
        isProActive: true,
        trialDaysRemaining,
      };
    }

    return {
      tier: 'free',
      isProActive: false,
      trialDaysRemaining: 0,
    };
  }

  async activateLicense(
    rawKey: string,
    licenseCfg: OrchidConfig['license']
  ): Promise<{ ok: boolean; message: string }> {
    const key = rawKey.trim();
    if (!key) {
      return { ok: false, message: 'License key cannot be empty.' };
    }

    const maskKey = (k: string): string =>
      k.length <= 8 ? '****' : `${k.slice(0, 4)}••••${k.slice(-4)}`;

    try {
      let valid = false;
      let errDetail = '';

      if (licenseCfg.provider === 'lemonsqueezy') {
        const endpoint =
          licenseCfg.verificationUrl ||
          'https://api.lemonsqueezy.com/v1/licenses/validate';
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            license_key: key,
            instance_name: os.hostname(),
          }),
        });
        const data = (await resp.json()) as {
          valid?: boolean;
          error?: string;
          meta?: { product_id?: number | string };
        };
        if (
          data.valid &&
          (!licenseCfg.productId ||
            String(data.meta?.product_id ?? '') === String(licenseCfg.productId))
        ) {
          valid = true;
        } else {
          errDetail = data.error ?? 'License validation failed.';
        }
      } else if (licenseCfg.provider === 'gumroad') {
        if (!licenseCfg.productId) {
          return {
            ok: false,
            message: 'Set "orchid.license.productId" in settings for Gumroad verification.',
          };
        }
        const endpoint =
          licenseCfg.verificationUrl || 'https://api.gumroad.com/v2/licenses/verify';
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            product_id: licenseCfg.productId,
            license_key: key,
          }).toString(),
        });
        const data = (await resp.json()) as { success?: boolean; message?: string };
        valid = Boolean(data.success);
        if (!valid) errDetail = data.message ?? 'Invalid Gumroad license key.';
      } else {
        if (!licenseCfg.verificationUrl) {
          return {
            ok: false,
            message: 'Set "orchid.license.verificationUrl" in settings for custom verification.',
          };
        }
        const resp = await fetch(licenseCfg.verificationUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            license_key: key,
            product_id: licenseCfg.productId,
            instance_name: os.hostname(),
          }),
        });
        const data = (await resp.json()) as { valid?: boolean; message?: string };
        valid = resp.ok && Boolean(data.valid);
        if (!valid) errDetail = data.message ?? `Verification returned HTTP ${resp.status}`;
      }

      if (!valid) {
        return { ok: false, message: errDetail };
      }

      await this.context.secrets.store(LICENSE_SECRET_KEY, key);
      await this.context.globalState.update(LICENSE_CACHE_KEY, {
        valid: true,
        verifiedAt: Date.now(),
        provider: licenseCfg.provider,
        keyPreview: maskKey(key),
      } satisfies CachedValidation);

      this._onDidChange.fire(this.getStatus());
      return { ok: true, message: 'Orchid Pro activated successfully!' };
    } catch (err) {
      return {
        ok: false,
        message: `Verification request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async deactivateLicense(): Promise<void> {
    await this.context.secrets.delete(LICENSE_SECRET_KEY);
    await this.context.globalState.update(LICENSE_CACHE_KEY, undefined);
    this._onDidChange.fire(this.getStatus());
  }
}
