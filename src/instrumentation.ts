export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { markLocalRequests } = await import("./lib/local");
    markLocalRequests();
  }
}
