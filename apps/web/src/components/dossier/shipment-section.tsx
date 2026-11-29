import Link from "next/link";
import { CommandForm } from "@/components/commands/command-form";
import type { LiveLotView } from "@/data/live/types";
import { kindTitles } from "@/lib/commands";
import { formatTonnes } from "@/lib/format";
import type { LendingActions } from "./lending-copy";

// The Custody tab's Shipment section (program-custody.md §12): the lot's custodian attests the
// release note as the departure document, then the lot's sole holder prepares a one-batch
// shipment of the whole lot. Nothing here marks a shipment or batch done; the command page shows
// only what devnet confirmed, and the batch appears on the custodian's phone from chain rows.

const RELEASE_NOTE_HINT =
  "The custodian's release note for this lot. PDF, JPEG or PNG, at most 20 MiB. Its SHA-256 is attested on chain.";

export function ShipmentSection({
  lot,
  context,
  actions,
}: {
  lot: LiveLotView;
  context: string;
  actions: LendingActions | null;
}) {
  const { lending } = lot;
  if (!lending || !actions) return null;
  const custodian = lot.custodian.id === context;
  const owner =
    lending.shownPosition.owner.id === context &&
    lot.position.positionQuantityKg === lot.quantityKg &&
    lot.quantityKg > 0n;
  if (!custodian && !owner) return null;
  const open = lending.openCommands.filter(
    ({ kind }) => kind === "attest_departure" || kind === "prepare_shipment",
  );
  const stored = lot.custody === "Stored";
  const { destinations, carriers } = lending.shipping;

  return (
    <section aria-labelledby="custody-shipment" className="flex flex-col gap-4">
      <h2 id="custody-shipment">Shipment</h2>
      <div className="work-panel gap-3">
        {stored ? (
          <p className="text-[13px]">
            {owner
              ? `Ship all ${formatTonnes(lot.quantityKg)} from ${lot.site.name} in one truckload. ${lot.custodian.name} attests the release note first; you then sign the shipment, and Thetis registers the batch once devnet confirms it.`
              : `Attest the release note for ${lot.id} so its owner can prepare the shipment. Your wallet signs the transaction; the Thetis fee sponsor pays the network fee.`}
          </p>
        ) : (
          <p className="text-[13px] text-(--ink-2)">
            The lot is {lot.custody.toLowerCase()}, so a new shipment can't be prepared.
          </p>
        )}
        {open.map((command) => (
          <div
            key={command.id}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-(--hair) border-t pt-2.5 text-[13px]"
          >
            <span>{kindTitles[command.kind]}: waiting for signatures or devnet</span>
            <Link className="text-(--act) underline" href={command.href}>
              Open the signing page
            </Link>
          </div>
        ))}
        {stored && (
          <div className="act-row">
            {custodian && (
              <CommandForm
                action="Attest departure document"
                kind="attest_departure"
                organisationId={actions.organisationId}
                context={context}
                args={{ lot: lending.lotAddress }}
                confirm={`Attest the release note of ${lot.id} as its departure document. Thetis records the file's SHA-256 on chain under ${lot.custodian.name}.`}
                upload={{
                  label: "Release note",
                  ownerOrganisationId: actions.organisationId,
                  lotId: lot.id,
                  purpose: "transport",
                  subjectRef: lending.lotAddress,
                  hint: RELEASE_NOTE_HINT,
                }}
                fields={[
                  {
                    name: "validForDays",
                    label: "Valid for days",
                    kind: "integer",
                    initial: "30",
                    hint: "1 to 365. The batch must leave the site before then.",
                  },
                ]}
                foot="Your wallet signs the transaction on the next page. The Thetis fee sponsor pays the network fee."
                primary={!owner}
              />
            )}
            {owner && destinations.length > 0 && carriers.length > 0 && (
              <CommandForm
                action="Prepare shipment"
                kind="prepare_shipment"
                organisationId={actions.organisationId}
                context={context}
                args={{ lot: lending.lotAddress }}
                confirm={`Ship all ${formatTonnes(lot.quantityKg)} of ${lot.id} from ${lot.site.name} as one batch. You sign the shipment text on the next page; after devnet confirms it, Thetis registers the batch and ${lot.custodian.name} holds it until it is handed to the carrier.`}
                fields={[
                  {
                    name: "destinationClass",
                    label: "Destination site",
                    kind: "select",
                    options: destinations.map(({ value, label, freeKg }) => ({
                      value,
                      label: `${label} (${formatTonnes(freeKg > 0n ? freeKg : 0n)} free)`,
                    })),
                  },
                  {
                    name: "carrier",
                    label: "Carrier",
                    kind: "select",
                    options: carriers,
                  },
                  {
                    name: "vehicleId",
                    label: "Vehicle registration",
                    kind: "text",
                    hint: "As on the consignment note. Spaces are ignored.",
                    half: true,
                  },
                  {
                    name: "consignmentNote",
                    label: "Consignment note number",
                    kind: "text",
                    hint: "This trip's note. A note already used can't ship again.",
                    half: true,
                  },
                ]}
                facts={[
                  { label: "Quantity", value: formatTonnes(lot.quantityKg) },
                  { label: "From", value: `${lot.custodian.name}, ${lot.site.name}` },
                  { label: "Batches", value: "1" },
                ]}
                names={{ owner: lot.custodian.name }}
                primary
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
}
