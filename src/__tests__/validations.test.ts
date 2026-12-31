import { describe, it, expect } from 'vitest';
import {
  createServerSchema,
  updateServerSchema,
} from '@/lib/validations/server';
import {
  updateMemberRoleSchema,
} from '@/lib/validations/member';

describe('Input Validation - Server Schemas', () => {
  describe('BDD: Create Server Validation', () => {
    it('should reject server name shorter than 3 characters', () => {
      const input = {
        name: 'ab',
        isRestricted: false,
      };

      const result = createServerSchema.safeParse(input);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('at least 3 characters');
      }
    });

    it('should reject server name longer than 100 characters', () => {
      const input = {
        name: 'a'.repeat(101),
        isRestricted: false,
      };

      const result = createServerSchema.safeParse(input);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('100 characters or less');
      }
    });

    it('should accept valid server name with isRestricted true', () => {
      const input = {
        name: 'Valid Server Name',
        isRestricted: true,
      };

      const result = createServerSchema.safeParse(input);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.name).toBe('Valid Server Name');
        expect(result.data.isRestricted).toBe(true);
      }
    });

    it('should default isRestricted to false when not provided', () => {
      const input = {
        name: 'Test Server',
      };

      const result = createServerSchema.safeParse(input);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.isRestricted).toBe(false);
      }
    });

    it('should trim whitespace from server name', () => {
      const input = {
        name: '  Trimmed Server  ',
        isRestricted: false,
      };

      const result = createServerSchema.safeParse(input);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.name).toBe('Trimmed Server');
      }
    });

    it('should reject whitespace-only, control-character-only and zero-width-only names', () => {
      for (const name of ['   ', '\u0007\u0007\u0007', '\u200b\u200b\u200b\u200b', '\u202e\u202e\u202e']) {
        expect(createServerSchema.safeParse({ name }).success).toBe(false);
      }
    });

    it('should clean a name the way a description is cleaned', () => {
      const result = createServerSchema.safeParse({ name: '  My\u202e   \u200bCrew\n ' });
      expect(result.success && result.data.name).toBe('My Crew');
    });
  });

  describe('BDD: Update Server Validation', () => {
    it('should accept valid name update', () => {
      const input = {
        name: 'Updated Server Name',
      };

      const result = updateServerSchema.safeParse(input);

      expect(result.success).toBe(true);
    });

    it('should accept isRestricted update only', () => {
      const input = {
        isRestricted: true,
      };

      const result = updateServerSchema.safeParse(input);

      expect(result.success).toBe(true);
    });

    it('should reject when no fields provided', () => {
      const input = {};

      const result = updateServerSchema.safeParse(input);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('At least one field must be provided');
      }
    });

    it('should reject invalid name in update', () => {
      const input = {
        name: 'ab', // Too short
      };

      const result = updateServerSchema.safeParse(input);

      expect(result.success).toBe(false);
    });
  });
});

describe('Input Validation - Member Role Schemas', () => {
  describe('BDD: Role Assignment Validation', () => {
    it('should accept MODERATOR role', () => {
      const input = {
        role: 'MODERATOR',
      };

      const result = updateMemberRoleSchema.safeParse(input);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.role).toBe('MODERATOR');
      }
    });

    it('should accept GUEST role', () => {
      const input = {
        role: 'GUEST',
      };

      const result = updateMemberRoleSchema.safeParse(input);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.role).toBe('GUEST');
      }
    });

    it('should reject OWNER role (immutable)', () => {
      const input = {
        role: 'OWNER',
      };

      const result = updateMemberRoleSchema.safeParse(input);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('Role must be MODERATOR or GUEST');
      }
    });

    it('should reject invalid role', () => {
      const input = {
        role: 'ADMIN',
      };

      const result = updateMemberRoleSchema.safeParse(input);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('Role must be MODERATOR or GUEST');
      }
    });

    it('should reject empty role', () => {
      const input = {
        role: '',
      };

      const result = updateMemberRoleSchema.safeParse(input);

      expect(result.success).toBe(false);
    });
  });
});

describe('Security - Injection Protection', () => {
  it('should handle SQL-like strings in server name', () => {
    const input = {
      name: "'; DROP TABLE servers; --",
    };

    const result = createServerSchema.safeParse(input);

    expect(result.success).toBe(true);
    if (result.success) {
      // Zod validates type and constraints but doesn't sanitize
      // Prisma handles SQL injection via parameterized queries
      expect(result.data.name).toBe("'; DROP TABLE servers; --");
    }
  });
});
