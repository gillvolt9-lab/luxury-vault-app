export class WorkerAuth {
  static verifyToken(token: string): boolean {
    const secret = process.env.WORKER_AUTH_TOKEN;
    if (!secret) return true; // In dev mode without token, allow all
    return token === secret;
  }
}
