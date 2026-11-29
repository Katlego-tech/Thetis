-- The shipping command kinds (program-custody.md §12): the source custodian attests the lot's
-- departure document (a transaction kind), and the owner prepares the shipment (a text kind)
-- whose batch the relay then registers itself. The custodian and owner roles live in the
-- signers jsonb, so they need no type change.
alter type public.command_kind add value 'attest_departure';
alter type public.command_kind add value 'prepare_shipment';
