import { describe, it, expect } from 'vitest';
import { config, envSchema } from './config.js';

describe('Config Loader', () => {
  it('should load a valid environment', () => {
    expect(['development', 'test', 'production']).toContain(config.env);
  });

  it('should have a valid postgres port greater than 0', () => {
    expect(config.postgres.port).toBeGreaterThan(0);
  });

  it('should have a valid redis port greater than 0', () => {
    expect(config.redis.port).toBeGreaterThan(0);
  });

  it('should expose config.app.clientOrigin as a valid URL string', () => {
    expect(typeof config.app.clientOrigin).toBe('string');
    expect(() => new URL(config.app.clientOrigin)).not.toThrow();
  });

  it('envSchema defaults CLIENT_ORIGIN to http://localhost:3000', () => {
    const parsed = envSchema.safeParse({
      POSTGRES_USER: 'test_user',
      POSTGRES_PASSWORD: 'test_password',
      POSTGRES_DB: 'test_db',
      POSTGRES_PORT: 5432,
      REDIS_PORT: 6379,
      GEMINI_API_KEY: 'test-key',
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.CLIENT_ORIGIN).toBe('http://localhost:3000');
    }
  });

  it('envSchema accepts a custom CLIENT_ORIGIN', () => {
    const parsed = envSchema.safeParse({
      POSTGRES_USER: 'test_user',
      POSTGRES_PASSWORD: 'test_password',
      POSTGRES_DB: 'test_db',
      POSTGRES_PORT: 5432,
      REDIS_PORT: 6379,
      GEMINI_API_KEY: 'test-key',
      CLIENT_ORIGIN: 'https://app.example.com',
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.CLIENT_ORIGIN).toBe('https://app.example.com');
    }
  });

  it('envSchema rejects an invalid CLIENT_ORIGIN (not a URL)', () => {
    const parsed = envSchema.safeParse({
      POSTGRES_USER: 'test_user',
      POSTGRES_PASSWORD: 'test_password',
      POSTGRES_DB: 'test_db',
      POSTGRES_PORT: 5432,
      REDIS_PORT: 6379,
      GEMINI_API_KEY: 'test-key',
      CLIENT_ORIGIN: 'not-a-url',
    });

    expect(parsed.success).toBe(false);
  });

  describe('Demo Endpoints Config (Phase 17 Amendment A2)', () => {
    it('envSchema defaults ENABLE_DEMO_ENDPOINTS to false', () => {
      const parsed = envSchema.safeParse({
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.ENABLE_DEMO_ENDPOINTS).toBe(false);
      }
    });

    it('envSchema accepts "true" and transforms to true boolean', () => {
      const parsed = envSchema.safeParse({
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
        ENABLE_DEMO_ENDPOINTS: 'true',
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.ENABLE_DEMO_ENDPOINTS).toBe(true);
      }
    });

    it('envSchema rejects non-enum values like "1" or "yes"', () => {
      const parsed = envSchema.safeParse({
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
        ENABLE_DEMO_ENDPOINTS: 'yes',
      });

      expect(parsed.success).toBe(false);
    });

    it('exposes config.app.enableDemoEndpoints as a boolean', () => {
      expect(typeof config.app.enableDemoEndpoints).toBe('boolean');
    });
  });

  describe('LangSmith Observability Config (Phase 14 OD-14)', () => {
    it('should have safe defaults when LangSmith environment variables are omitted', () => {
      expect(config.langsmith).toBeDefined();
      expect(config.langsmith.project).toBe('orchestrai');
      expect(config.langsmith.endpoint).toBe('https://api.smith.langchain.com');
      // Tracing disabled if no API key is supplied
      if (!process.env['LANGCHAIN_API_KEY']) {
        expect(config.langsmith.tracingEnabled).toBe(false);
      }
    });

    it('envSchema defaults LANGCHAIN_TRACING_V2 to false and provides standard defaults', () => {
      const parsed = envSchema.safeParse({
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.LANGCHAIN_TRACING_V2).toBe('false');
        expect(parsed.data.LANGCHAIN_PROJECT).toBe('orchestrai');
        expect(parsed.data.LANGCHAIN_ENDPOINT).toBe('https://api.smith.langchain.com');
        expect(parsed.data.LANGCHAIN_API_KEY).toBeUndefined();
      }
    });

    it('envSchema accepts explicit LangSmith configuration', () => {
      const parsed = envSchema.safeParse({
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
        LANGCHAIN_TRACING_V2: 'true',
        LANGCHAIN_API_KEY: 'ls__mock_api_key_123',
        LANGCHAIN_PROJECT: 'orchestrai-production',
        LANGCHAIN_ENDPOINT: 'https://custom.smith.endpoint.com',
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.LANGCHAIN_TRACING_V2).toBe('true');
        expect(parsed.data.LANGCHAIN_API_KEY).toBe('ls__mock_api_key_123');
        expect(parsed.data.LANGCHAIN_PROJECT).toBe('orchestrai-production');
        expect(parsed.data.LANGCHAIN_ENDPOINT).toBe('https://custom.smith.endpoint.com');
      }
    });
  });

  describe('Email Config', () => {
    it('exposes email config with apiKey, from, and dryRun', () => {
      expect(config.email).toBeDefined();
      expect(typeof config.email.apiKey).toBe('string');
      expect(typeof config.email.from).toBe('string');
      expect(typeof config.email.dryRun).toBe('boolean');
    });

    it('envSchema defaults EMAIL_DRY_RUN to true when NODE_ENV is test', () => {
      const parsed = envSchema.safeParse({
        NODE_ENV: 'test',
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.EMAIL_DRY_RUN).toBe(true);
        expect(parsed.data.EMAIL_FROM).toBe('OrchestrAI Support <onboarding@resend.dev>');
      }
    });

    it('envSchema defaults EMAIL_DRY_RUN to false when NODE_ENV is production or development', () => {
      const parsedProd = envSchema.safeParse({
        NODE_ENV: 'production',
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
      });

      expect(parsedProd.success).toBe(true);
      if (parsedProd.success) {
        expect(parsedProd.data.EMAIL_DRY_RUN).toBe(false);
      }
    });

    it('envSchema accepts explicit EMAIL_DRY_RUN string', () => {
      const parsed = envSchema.safeParse({
        NODE_ENV: 'test',
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
        POSTGRES_DB: 'test_db',
        POSTGRES_PORT: 5432,
        REDIS_PORT: 6379,
        GEMINI_API_KEY: 'test-key',
        EMAIL_DRY_RUN: 'false',
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.EMAIL_DRY_RUN).toBe(false);
      }
    });
  });

  describe('Phase 40-B.0 — retrieval.hybridEnabled', () => {
    const requiredBaseEnv = {
      POSTGRES_USER: 'test_user',
      POSTGRES_PASSWORD: 'test_password',
      POSTGRES_DB: 'test_db',
      POSTGRES_PORT: 5432,
      REDIS_PORT: 6379,
      GEMINI_API_KEY: 'test-key',
    };

    it('defaults to false when RETRIEVAL_HYBRID_ENABLED is unset', () => {
      expect(config.retrieval.hybridEnabled).toBe(false);
      const parsed = envSchema.parse(requiredBaseEnv);
      expect(parsed.RETRIEVAL_HYBRID_ENABLED).toBe(false);
    });

    it('parses RETRIEVAL_HYBRID_ENABLED=true to boolean true', () => {
      const parsed = envSchema.parse({
        ...requiredBaseEnv,
        RETRIEVAL_HYBRID_ENABLED: 'true',
      });
      expect(parsed.RETRIEVAL_HYBRID_ENABLED).toBe(true);
    });

    it('parses RETRIEVAL_HYBRID_ENABLED=false to boolean false', () => {
      const parsed = envSchema.parse({
        ...requiredBaseEnv,
        RETRIEVAL_HYBRID_ENABLED: 'false',
      });
      expect(parsed.RETRIEVAL_HYBRID_ENABLED).toBe(false);
    });
  });
});
