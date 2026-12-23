export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installCacheControlStatusGuard } = await import(
      "./lib/http-cache-guard"
    );
    installCacheControlStatusGuard();
  }
}
