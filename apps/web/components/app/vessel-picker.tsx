"use client";

import { VESSELS } from "@temt/calculator";
import { Field, Select } from "../ui";

const TYPES = [...new Set(VESSELS.map((vessel) => vessel.type))];

/** Vessel type, then its size: GLEC v3.3's sea categories, in two short lists instead of one long one. */
export function VesselPicker({ value, onChange, labelPrefix = "" }: { value: string; onChange: (vesselId: string) => void; labelPrefix?: string }) {
  const current = VESSELS.find((vessel) => vessel.id === value) ?? VESSELS[0]!;
  const sizes = VESSELS.filter((vessel) => vessel.type === current.type);
  const chooseType = (type: string) => {
    const options = VESSELS.filter((vessel) => vessel.type === type);
    // Keep a similar position in the size range when switching type (a mid-size bulk carrier becomes a mid-size tanker).
    const position = sizes.indexOf(current) / Math.max(1, sizes.length - 1);
    onChange(options[Math.round(position * (options.length - 1))]!.id);
  };
  return (
    <div className="grid items-start gap-3 sm:grid-cols-2">
      <Field label="Vessel type"><Select ariaLabel={`${labelPrefix}Vessel type`} value={current.type} onChange={chooseType} options={TYPES.map((type) => ({ value: type, label: type }))} /></Field>
      <Field label="Vessel size"><Select ariaLabel={`${labelPrefix}Vessel size`} value={current.id} onChange={onChange} options={sizes.map((vessel) => ({ value: vessel.id, label: vessel.size }))} /></Field>
    </div>
  );
}
