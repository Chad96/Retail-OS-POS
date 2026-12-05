import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireBusiness, requireUser, type AuthGuards } from '../../core/auth/auth-guards.js';
import type { AppContext } from '../../core/context.js';
import {
  closeShiftBody,
  createRegisterBody,
  currentShiftQuery,
  listRegistersQuery,
  listShiftsQuery,
  openShiftBody,
  registerParams,
  shiftParams,
  updateRegisterBody,
} from './registers.schema.js';
import {
  closeShift,
  createRegister,
  getCurrentShift,
  getShift,
  listRegisters,
  listShifts,
  openShift,
  updateRegister,
  type Db,
} from './registers.service.js';

export async function registersRoutes(
  app: FastifyInstance,
  { ctx, guards }: { ctx: AppContext; guards: AuthGuards },
): Promise<void> {
  /** Reads go through the caller's own client, so Row Level Security applies. */
  const db = (request: FastifyRequest): Db => ({
    userDb: ctx.db.forUser(requireUser(request).accessToken),
    service: ctx.db.service,
  });
  const view = { preHandler: guards.authorize('registers.view') };
  const manage = { preHandler: guards.authorize('registers.manage') };
  const operate = { preHandler: guards.authorize('shifts.operate') };

  app.get('/registers', view, async (request) => {
    const { branchId } = listRegistersQuery.parse(request.query);
    return listRegisters(db(request), requireBusiness(request), branchId);
  });

  app.post('/registers', manage, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = createRegisterBody.parse(request.body);
    const register = await createRegister(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(register);
  });

  app.patch(
    '/registers/:registerId',
    manage,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { registerId } = registerParams.parse(request.params);
      const body = updateRegisterBody.parse(request.body);
      await updateRegister(
        db(request),
        requireUser(request).id,
        requireBusiness(request),
        registerId,
        body,
      );
      return reply.status(204).send();
    },
  );

  // The caller's own open shift at a branch, and whether selling there needs one.
  app.get('/shifts/current', view, async (request) => {
    const { branchId } = currentShiftQuery.parse(request.query);
    return getCurrentShift(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      branchId,
    );
  });

  app.get('/shifts', view, async (request) => {
    const query = listShiftsQuery.parse(request.query);
    return listShifts(db(request), requireBusiness(request), query);
  });

  app.get('/shifts/:shiftId', view, async (request) => {
    const { shiftId } = shiftParams.parse(request.params);
    return getShift(db(request), requireBusiness(request), shiftId);
  });

  app.post('/shifts', operate, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = openShiftBody.parse(request.body);
    const shift = await openShift(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      body,
    );
    return reply.status(201).send(shift);
  });

  app.post('/shifts/:shiftId/close', operate, async (request) => {
    const { shiftId } = shiftParams.parse(request.params);
    const body = closeShiftBody.parse(request.body);
    return closeShift(
      db(request),
      requireUser(request).id,
      requireBusiness(request),
      shiftId,
      body,
    );
  });
}
