import Image from 'next/image';

/**
 * The launcher's backdrop (from rhino-launcher): faint grid, rhino watermark
 * and three slow-drifting colour blobs. Fixed and non-interactive, behind the
 * signed-in shell.
 */
export default function ShellBackground() {
  return (
    <div className="fixed inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <div className="absolute inset-0 bg-grid" />

      <div className="absolute inset-0 flex items-center justify-center">
        <Image
          src="/rhino-logo.png"
          alt=""
          width={480}
          height={480}
          className="opacity-[0.05]"
          priority
        />
      </div>

      <div
        className="blob-a absolute rounded-full bg-amber-500 opacity-[0.13]"
        style={{ top: '-180px', left: '-140px', width: '580px', height: '580px', filter: 'blur(100px)' }}
      />
      <div
        className="blob-b absolute rounded-full bg-violet-500 opacity-[0.11]"
        style={{ bottom: '-120px', right: '-100px', width: '520px', height: '520px', filter: 'blur(110px)' }}
      />
      <div
        className="blob-c absolute rounded-full bg-sky-500 opacity-[0.09]"
        style={{ top: '38%', left: '52%', width: '420px', height: '420px', filter: 'blur(120px)' }}
      />
    </div>
  );
}
