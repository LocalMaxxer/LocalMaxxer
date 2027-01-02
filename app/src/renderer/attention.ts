export interface AttentionTarget {
  key: string;
  bot: string;
  pending(): boolean;
  open(): void;
}

// Session-local only: never persist an actionable notification across restarts.
export function createAttention() {
  const targets = new Map<string, AttentionTarget>();
  let seq = 0;
  return {
    register(target: AttentionTarget): string | null {
      for (const [token, old] of targets) {
        if (!old.pending()) targets.delete(token);
        else if (old.key === target.key) return null;
      }
      if (!target.pending()) return null;
      const token = `attention-${Date.now().toString(36)}-${++seq}`;
      targets.set(token, target);
      return token;
    },
    open(bot: string, token: string): boolean {
      const target = targets.get(token);
      if (!target || target.bot !== bot || !target.pending()) return false;
      target.open();
      return true;
    },
  };
}
