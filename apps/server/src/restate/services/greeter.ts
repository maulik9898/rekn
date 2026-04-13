import * as restate from "@restatedev/restate-sdk";

export const greeter = restate.service({
  name: "Greeter",
  handlers: {
    greet: async (ctx: restate.Context, { name }: { name: string }) => {
      const greetingId = ctx.rand.uuidv4();

      await ctx.run("create-greeting", () => {
        ctx.console.log(`Creating greeting ${greetingId} for ${name}`);
        return { greetingId, name };
      });

      await ctx.sleep({ seconds: 1 });

      await ctx.run("send-reminder", () => {
        ctx.console.log(`Sending reminder for ${greetingId}`);
        return true;
      });

      return { greetingId, message: `Hello, ${name}!` };
    },
  },
});

export type Greeter = typeof greeter;
