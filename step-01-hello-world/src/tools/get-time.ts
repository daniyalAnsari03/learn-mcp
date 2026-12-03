import { z } from "zod";

export const getTimeInput = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Optional IANA time zone name, for example 'Asia/Karachi' or 'Europe/London'. Leave it out to get UTC.",
    ),
});

export const getTimeOutput = z.object({
  timezone: z.string().describe("The IANA time zone that was used."),
  iso: z.string().describe("The current instant in ISO 8601 (UTC)."),
  local: z.string().describe("The current date and time in that time zone, human readable."),
});

export type GetTimeInput = z.infer<typeof getTimeInput>;
export type GetTimeOutput = z.infer<typeof getTimeOutput>;

/** Thrown for a time zone name Intl does not know, so the tool can say so clearly. */
export class UnknownTimezoneError extends Error {}

// `now` is a parameter so tests can pass a fixed date.
export function getTime({ timezone = "UTC" }: GetTimeInput, now: Date = new Date()): GetTimeOutput {
  let local: string;
  try {
    local = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "long",
    }).format(now);
  } catch {
    // Intl throws a RangeError for an unknown time zone.
    throw new UnknownTimezoneError(
      `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi", or leave it out for UTC.`,
    );
  }
  return { timezone, iso: now.toISOString(), local };
}
