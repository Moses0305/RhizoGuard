import React, { useState } from 'react';
import { Camera } from 'lucide-react';
import type { DetectionBox, MangroveHealthStatus } from '../types/telemetry';
import { formatHealthStatusLabel } from '../utils/telemetryLogic';

interface VisionBoundingBoxOverlayProps {
  imageUrl: string;
  alt: string;
  status: MangroveHealthStatus;
  detections: DetectionBox[];
  showBoxes: boolean;
  className?: string;
}

function getBoxStrokeColor(label: string, status: MangroveHealthStatus): string {
  const lower = label.toLowerCase();
  if (
    lower.includes('human') ||
    lower.includes('tool') ||
    lower.includes('damage') ||
    lower.includes('broken') ||
    lower.includes('vessel')
  ) {
    return '#EF4444';
  }
  if (lower.includes('healthy') || lower.includes('prop_root_network')) {
    return '#10B981';
  }
  if (
    lower.includes('discolor') ||
    lower.includes('loss') ||
    lower.includes('change')
  ) {
    return '#F59E0B';
  }
  if (status === 'HUMAN_PRESENCE' || status === 'PHYSICAL_DAMAGE') {
    return '#EF4444';
  }
  if (
    status === 'LEAF_DISCOLORATION' ||
    status === 'LEAF_LOSS' ||
    status === 'CANOPY_CHANGE'
  ) {
    return '#F59E0B';
  }
  return '#10B981';
}

export const VisionBoundingBoxOverlay: React.FC<VisionBoundingBoxOverlayProps> = ({
  imageUrl,
  alt,
  status,
  detections,
  showBoxes,
  className = '',
}) => {
  const [imgError, setImgError] = useState(false);

  return (
    <div
      className={`relative w-full aspect-[4/3] overflow-hidden rounded-xl bg-slate-900 ${className}`}
    >
      {!imgError && imageUrl ? (
        <img
          src={imageUrl}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#061217] via-[#0D2129] to-[#0A2E2A] p-6 text-center">
          <Camera className="h-10 w-10 text-teal-400/70 mb-2" />
          <p className="text-sm font-medium text-slate-200">
            Pi Camera Module 3 — {formatHealthStatusLabel(status)}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Snapshot metadata preserved in telemetry log
          </p>
        </div>
      )}

      {showBoxes && detections.length > 0 && (
        <svg
          viewBox="0 0 640 480"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-label="AI Detection Bounding Boxes"
        >
          {detections.map((det, idx) => {
            const [x1, y1, x2, y2] = det.bbox;
            const width = Math.max(12, x2 - x1);
            const height = Math.max(12, y2 - y1);
            const stroke = getBoxStrokeColor(det.label, status);
            const labelText = `${det.label} ${Math.round(det.confidence * 100)}%`;
            const pillWidth = Math.min(260, Math.max(115, labelText.length * 7.8 + 16));
            const labelY = y1 >= 26 ? y1 - 24 : y1 + 4;

            return (
              <g key={`${det.label}-${idx}`}>
                <rect
                  x={x1}
                  y={y1}
                  width={width}
                  height={height}
                  fill={stroke}
                  fillOpacity="0.10"
                  stroke={stroke}
                  strokeWidth="3"
                  rx="4"
                />
                {/* Corner reticle ticks */}
                <path
                  d={`M ${x1} ${y1 + 14} V ${y1} H ${x1 + 14} M ${x2 - 14} ${y1} H ${x2} V ${y1 + 14} M ${x1} ${y2 - 14} V ${y2} H ${x1 + 14} M ${x2 - 14} ${y2} H ${x2} V ${y2 - 14}`}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeOpacity="0.85"
                  strokeWidth="2"
                />
                <rect
                  x={x1}
                  y={labelY}
                  width={pillWidth}
                  height="22"
                  rx="4"
                  fill={stroke}
                  fillOpacity="0.92"
                />
                <text
                  x={x1 + 8}
                  y={labelY + 15}
                  fill="#FFFFFF"
                  fontSize="12"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="600"
                >
                  {labelText}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
};
