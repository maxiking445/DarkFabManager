import { z } from 'zod';
import { row, run } from './db.ts';
import type { components } from '@darkfab/contract/schema';

type UserProfile = components['schemas']['UserProfile'];

export const userProfileSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  avatar: z.string().max(350_000).regex(/^(?:data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2})?$/).optional()
});

export function userProfile(): UserProfile | null {
  const profile = row('SELECT name,avatar FROM user_profile WHERE id=1');
  return profile ? { name: profile.name, avatar: profile.avatar } : null;
}

export function saveUserProfile(profile: UserProfile) {
  run(`INSERT INTO user_profile(id,name,avatar) VALUES (1,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar`, profile.name, profile.avatar);
}
