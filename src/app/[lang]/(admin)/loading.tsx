/**
 * (admin) 路由组加载态。
 *
 * 动画参考 Cloudflare Dashboard 的加载状态：
 * - 四个虚线圆环沿不同相位流动（stroke-dashoffset 循环）；
 * - 文字带高光扫过（background-clip: text + 位移动画）；
 * - 三个省略点按 step-end 依次出现。
 *
 * 图形颜色全部使用 `currentColor`，由 `text-muted-foreground` 提供，
 * 因此会自动跟随 `src/config/themes.ts` 里的任意主题（含明暗切换）。
 * 具体动画定义见 `src/styles/globals.css` 的 `.cf-loader` 段。
 */
export default function AdminLoading() {
  return (
    <div
      className="bg-background text-muted-foreground flex min-h-screen flex-col items-center justify-center gap-6"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="cf-loader"
        viewBox="-22 -19 132.45 84"
        width="420"
        height="266.365"
        aria-hidden="true"
      >
        <defs>
          <pattern
            id="cf-flare-hatch"
            patternUnits="userSpaceOnUse"
            width="1.4"
            height="1.4"
            patternTransform="rotate(35)"
          >
            <path
              className="cf-hatch-line"
              d="M0 -1V4"
              fill="none"
              strokeWidth=".16"
            />
          </pattern>
          <mask
            id="cf-flare-hatch-cutout"
            className="cf-mask"
            maskUnits="userSpaceOnUse"
            maskContentUnits="userSpaceOnUse"
            x="-22"
            y="-19"
            width="132.45"
            height="84"
          >
            <rect x="-22" y="-19" width="132.45" height="84" fill="white" />
            <g transform="translate(64.61534496 29.96759559)">
              <g transform="scale(1 .95)">
                <path
                  fill="black"
                  stroke="black"
                  strokeWidth=".5"
                  strokeLinejoin="round"
                  transform="translate(-64.61534496 -29.96759559)"
                  d="M23.87556708 29.83797797C23.97926118 29.52689566 24.29034349 29.29358393 24.62734932 29.26766040 L56.82436811 28.85288399 C60.63512638 28.67141931 64.78289047 25.58651977 66.23460791 21.80168503 L68.07517822 17.00583279 C68.53960162 15.79571550 70.01457029 16.53779857 69.65651329 17.78353856 L68.41218406 22.11276734 C67.86779002 23.97926118 68.07517822 25.69021387 68.98250162 26.96046662 C69.81205444 28.12702528 71.21192482 28.80103694 72.89695399 28.87880752 L79.68891769 29.29358393 C79.89630590 29.29358393 80.07777058 29.39727803 80.18146468 29.55281918 C80.28515878 29.70836034 80.31108231 29.94167207 80.25923526 30.12313675 C80.15554115 30.43421905 79.84445885 30.66753078 79.50745301 30.69345431 L72.43033052 31.10823072 C68.59364874 31.28969540 64.47180817 34.37459494 63.02009073 38.15942968 L62.50162022 39.48152949 C62.02840243 40.68823487 60.05384545 40.67827780 60.40181465 39.42968244 L60.84251458 37.84834738 C61.38690862 35.98185353 61.17952041 34.27090084 60.27219702 33.00064809 C59.44264420 31.83408944 58.04277382 31.16007777 56.35774465 31.08230719 L24.44588464 30.66753078 C24.23849644 30.66753078 24.05703176 30.56383668 23.95333765 30.40829553 C23.84964355 30.25275437 23.82372003 30.04536617 23.87556708 29.83797797Z"
                />
              </g>
            </g>
          </mask>
        </defs>
        <g className="cf-guide-layer" mask="url(#cf-flare-hatch-cutout)">
          <g transform="translate(64.61534496 29.96759559)">
            <g transform="scale(1 .95)">
              <g transform="translate(-64.61534496 -29.96759559)">
                <g className="cf-guides">
                  <path d="M-22 29.96759559L110.45 29.96759559M81.16973097 -19L52.77200370 65" />
                </g>
              </g>
            </g>
          </g>
        </g>
        <g className="cf-circle-layer" mask="url(#cf-flare-hatch-cutout)">
          <circle
            className="cf-ring"
            pathLength="100"
            cx="13.4"
            cy="37.48"
            r="13.4"
          />
          <circle
            className="cf-ring cf-ring-b"
            pathLength="100"
            cx="22.123"
            cy="21.767"
            r="9.407"
          />
          <circle
            className="cf-ring cf-ring-c"
            pathLength="100"
            cx="47.626"
            cy="20.95"
            r="20.95"
          />
          <circle
            className="cf-ring cf-ring-d"
            pathLength="100"
            cx="70.953"
            cy="34.776"
            r="17.418"
          />
        </g>
        <g transform="translate(64.61534496 29.96759559)">
          <g transform="scale(1 .95)">
            <path
              className="cf-sparkle"
              transform="translate(-64.61534496 -29.96759559)"
              d="M23.87556708 29.83797797C23.97926118 29.52689566 24.29034349 29.29358393 24.62734932 29.26766040 L56.82436811 28.85288399 C60.63512638 28.67141931 64.78289047 25.58651977 66.23460791 21.80168503 L68.07517822 17.00583279 C68.53960162 15.79571550 70.01457029 16.53779857 69.65651329 17.78353856 L68.41218406 22.11276734 C67.86779002 23.97926118 68.07517822 25.69021387 68.98250162 26.96046662 C69.81205444 28.12702528 71.21192482 28.80103694 72.89695399 28.87880752 L79.68891769 29.29358393 C79.89630590 29.29358393 80.07777058 29.39727803 80.18146468 29.55281918 C80.28515878 29.70836034 80.31108231 29.94167207 80.25923526 30.12313675 C80.15554115 30.43421905 79.84445885 30.66753078 79.50745301 30.69345431 L72.43033052 31.10823072 C68.59364874 31.28969540 64.47180817 34.37459494 63.02009073 38.15942968 L62.50162022 39.48152949 C62.02840243 40.68823487 60.05384545 40.67827780 60.40181465 39.42968244 L60.84251458 37.84834738 C61.38690862 35.98185353 61.17952041 34.27090084 60.27219702 33.00064809 C59.44264420 31.83408944 58.04277382 31.16007777 56.35774465 31.08230719 L24.44588464 30.66753078 C24.23849644 30.66753078 24.05703176 30.56383668 23.95333765 30.40829553 C23.84964355 30.25275437 23.82372003 30.04536617 23.87556708 29.83797797Z"
            />
          </g>
        </g>
      </svg>

      <p className="text-sm leading-relaxed font-medium tracking-tight">
        <span className="cf-loading-text">正在加载后台</span>
        <span
          className="-ml-[0.18em] inline-flex w-[1.1em] text-left whitespace-nowrap"
          aria-hidden="true"
        >
          <span className="cf-loading-dot">.</span>
          <span className="cf-loading-dot">.</span>
          <span className="cf-loading-dot">.</span>
        </span>
      </p>
    </div>
  );
}
