declare module '*/api/stream.js' {
  export const ALLOWED_SOUNDCLOUD_HOSTS: Set<string>;
  export function isPrivateOrReservedHostname(hostname: string): boolean;
  export function validateStreamUrl(
    rawUrl: string,
    mode?: 'soundcloud' | 'preview'
  ): { valid: boolean; url?: string; reason?: string };
  export function resetResolverCachesForTests(): void;
  export default function handler(
    req: {
      method?: string;
      headers?: Record<string, string | undefined>;
      url?: string;
    },
    res: {
      setHeader: (name: string, value: string) => void;
      writeHead: (statusCode: number, headers?: Record<string, string>) => void;
      end: (body?: string) => void;
    }
  ): Promise<void>;
}
