import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { bridge } from "../bridge/index.js";
import { encryptTemplate } from "../crypto/templates.js";
import { requireAdmin } from "../auth.js";
import { logAdminAction } from "../audit.js";
import { findDuplicate } from "../enrollCheck.js";

const EnrollBody = z.object({
  name: z.string()
    .min(3, "Name is too short")
    .max(100)
    .refine((val) => val.trim().includes(" "), {
      message: "Please provide a full name (First and Last name)",
    }),
  role: z.string().min(1).max(50).default("user"),
});
// Array of finger names for error messages
const FINGER_NAMES = [
  "Right Thumb", "Right Index", "Right Middle", "Right Ring", "Right Pinky",
  "Left Thumb", "Left Index", "Left Middle", "Left Ring", "Left Pinky"
];

export async function userRoutes(app: FastifyInstance): Promise<void> {
    app.post(
    "/users/enroll",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const parsed = EnrollBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request body" });
      }
      const { name, role } = parsed.data;
      const adminId = req.admin!.adminId;

      const result = await bridge.capture(); 
      if (!result.ok) {
        return reply.code(502).send({ error: "Failed to read finger", reason: result.error });
      }

      // 2. Check against existing database users
      try {
        const dup = await findDuplicate(result.fmd);
        if (dup) {
          await logAdminAction(adminId, "ENROLL_BLOCKED_DUPLICATE", dup.userId, `attempted name=${name}`);
          return reply.code(409).send({
            error: `This finger is already enrolled as ${dup.name}`,
            reason: "ALREADY_ENROLLED",
            existingName: dup.name,
          });
        }
      } catch {
        return reply.code(502).send({ error: "Couldn't check existing fingerprints", reason: "BRIDGE_ERROR" });
      }

      // 3. Encrypt and save this single finger
      const enc = encryptTemplate(result.fmd);
      
      // If this is the first finger, create the user. Otherwise, add to existing.
      // (We'll pass a temporary userId from the frontend to link them)
      const existingUser = await prisma.user.findFirst({ where: { name } });
      
      let user;
      if (existingUser) {
        user = existingUser;
        await prisma.template.create({
          data: {
            userId: user.id,
            fmd: enc.ciphertext,
            iv: enc.iv,
            authTag: enc.authTag,
          }
        });
      } else {
        user = await prisma.user.create({
          data: {
            name,
            role,
            templates: {
              create: {
                fmd: enc.ciphertext,
                iv: enc.iv,
                authTag: enc.authTag,
              },
            },
          },
        });
      }

      return reply.code(201).send({ user, scansUsed: 1 });
    }
  );

  // GET /users — list users, no templates
  app.get("/users", { preHandler: requireAdmin }, async (_req, reply) => {
    const users = await prisma.user.findMany({
      select: { id: true, name: true, role: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    return reply.send({ users });
  });

  // DELETE /users/:id — delete a user (templates cascade)
  app.delete(
    "/users/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const params = z.object({ id: z.string().min(1) }).safeParse(req.params);
      if (!params.success) {
        return reply.code(400).send({ error: "Invalid user id" });
      }

      try {
        await prisma.user.delete({ where: { id: params.data.id } });
      } catch {
        return reply.code(404).send({ error: "User not found" });
      }

      await logAdminAction(req.admin!.adminId, "DELETE_USER", params.data.id);

      return reply.code(204).send();
    }
  );
}