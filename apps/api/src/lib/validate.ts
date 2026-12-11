import { z } from 'zod';
import { badRequest } from './errors.ts';

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    const where = first?.path.length ? `${first.path.join('.')}: ` : '';
    throw badRequest(`${where}${first?.message ?? 'Invalid input'}`, z.treeifyError(r.error));
  }
  return r.data;
}

export const uuidParam = z.object({ id: z.uuid() });
export const teamParam = z.object({ teamId: z.uuid() });
