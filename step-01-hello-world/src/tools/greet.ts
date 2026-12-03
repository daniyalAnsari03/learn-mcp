import { z } from "zod";

// One Zod schema gives the TypeScript type, the runtime check and the JSON
// Schema the model sees. The descriptions are written for the model.
export const greetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "name must not be empty")
    .max(100, "name must be 100 characters or fewer")
    .describe("The name of the person to greet, for example 'Daniyal'."),
});

export const greetOutput = z.object({
  greeting: z.string().describe("The friendly greeting text."),
});

export type GreetInput = z.infer<typeof greetInput>;
export type GreetOutput = z.infer<typeof greetOutput>;

// Plain business logic: no MCP and no Cloudflare here, so it is easy to test.
export function greet({ name }: GreetInput): GreetOutput {
  return { greeting: `Hello, ${name}! Welcome to Stockroom's MCP server.` };
}
