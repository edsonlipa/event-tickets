import { LogoIllapa } from "@/components/LogoIllapa";

export function PieDePagina() {
  return (
    <footer className="mx-auto mt-10 max-w-md px-3 text-center text-sm text-ink">
      <p className="flex items-center justify-center gap-2 font-extrabold">
        <LogoIllapa className="h-7 w-7 shrink-0" />
        Illapa Systems
      </p>
      <p className="mt-3">
        ¿Organizas un evento?{" "}
        <a href="mailto:admin@illapasystems.com" className="font-bold text-event-green underline decoration-2 underline-offset-4">
          admin@illapasystems.com
        </a>
      </p>
    </footer>
  );
}
