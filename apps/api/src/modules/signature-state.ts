import type { Client } from "../db.ts";

const column = { estimate: "estimate_id", quote: "quote_id" } as const;
/** Stand der Unterschrift für die interne Ansicht: letzter Link und vorhandene Unterschrift */
export const signatureState = async (c: Client, kind: keyof typeof column, id: string): Promise<object> => (await c.query(
  `SELECT (SELECT json_build_object('id', r.id, 'status', CASE WHEN r.status = 'open' AND r.expires_at < now() THEN 'expired' ELSE r.status END, 'name', r.recipient_name, 'email', r.recipient_email, 'createdAt', r.created_at, 'openedAt', r.opened_at, 'expiresAt', r.expires_at)
           FROM signature_request r WHERE r.${column[kind]} = $1 ORDER BY r.created_at DESC LIMIT 1) AS request,
          (SELECT json_build_object('name', s.name, 'channel', s.channel, 'at', s.created_at) FROM signature_proof s WHERE s.${column[kind]} = $1) AS signed`, [id])).rows[0];
