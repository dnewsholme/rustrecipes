export interface ParsedDuration {
  label: string;
  seconds: number;
  minutes: number;
}

/**
 * Extracts cooking durations from step text, supporting both simple and
 * compound expressions such as:
 * - "2hrs 30mins", "2 hr, 30 min", "1h 15m"
 * - "1 hour and 30 minutes", "1 hour 20 min 30 sec"
 * - "1.5 hours", "45 mins", "90 seconds"
 */
export function extractDurations(text: string): ParsedDuration[] {
  const results: ParsedDuration[] = [];
  // Match explicit compound or single durations reliably (including h/m/s shorthand)
  const tokenRe =
    /\b(?:(\d+(?:\.\d+)?)\s*(?:hrs?|hours?|h)\b(?:[\s,]+(?:and\s+)?(\d+(?:\.\d+)?)\s*(?:mins?|minutes?|m)\b)?(?:[\s,]+(?:and\s+)?(\d+(?:\.\d+)?)\s*(?:secs?|seconds?|s)\b)?|(\d+(?:\.\d+)?)\s*(?:mins?|minutes?|m)\b(?:[\s,]+(?:and\s+)?(\d+(?:\.\d+)?)\s*(?:secs?|seconds?|s)\b)?|(\d+(?:\.\d+)?)\s*(?:secs?|seconds?|s)\b)/gi;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    const hrs = m[1] ? parseFloat(m[1]) : 0;
    const mins = m[2] ? parseFloat(m[2]) : m[4] ? parseFloat(m[4]) : 0;
    const secs = m[3] ? parseFloat(m[3]) : m[5] ? parseFloat(m[5]) : m[6] ? parseFloat(m[6]) : 0;

    const totalSeconds = Math.round(hrs * 3600 + mins * 60 + secs);
    if (totalSeconds <= 0) continue;

    results.push({
      label: m[0].replace(/\s+/g, ' ').trim(),
      seconds: totalSeconds,
      minutes: Math.max(1 / 60, totalSeconds / 60),
    });
  }

  return results;
}

export function formatTimerSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}
