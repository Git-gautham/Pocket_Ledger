export const metadata = { title: "Offline" };

export default function Offline() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6 text-center">
      <div>
        <h1 className="text-xl font-semibold">You're offline</h1>
        <p className="mt-2 text-sm text-muted">Pages you opened recently still work. New data loads when you're back online.</p>
      </div>
    </main>
  );
}
