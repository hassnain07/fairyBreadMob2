export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'rejected';
export type PaymentType = 'term' | 'individual_class' | 'assessment';

/**
 * Exactly what `components/ui/ProofPicker` returns.
 * IMPORTANT: `type` is just 'image' | 'document' (what kind of file it is) — it is NOT a MIME type.
 * The real MIME type is `mimeType`. Never use `type` as a Content-Type header.
 */
export type ProofFile = {
  uri: string;
  name: string;
  type?: 'image' | 'document';
  mimeType?: string;
  size?: number;
};

export type Payment = {
  id: string;
  family_id: string;
  family_name?: string;
  type: PaymentType;
  amount_cents: number;
  gst_cents: number;
  total_cents: number;
  status: PaymentStatus;
  reference: string;
  school_term_id?: string;
  class_session_id?: string;
  term_label?: string;
  proof_filename?: string;
  review_note?: string;
  details: {
    child_name?: string;
    subject?: string;
    day?: string;
    time?: string;
    tutor?: string;
    label?: string;
    start_date?: string;
    end_date?: string;
    starts_at?: string;
  };
  created_at: string;
};

export type PaymentIntent =
  | { type: 'term'; familyId: string; paymentId?: string; schoolTermId?: string; proof: ProofFile }
  | { type: 'individual_class'; familyId: string; paymentId?: string; sessionId: string; childId?: string; proof: ProofFile }
  | { type: 'assessment'; familyId: string; paymentId?: string; childId: string; assessmentDate: string; assessmentTime: string; proof: ProofFile };

export type PriceQuote = {
  base_cents: number;
  registration_cents: number;
  amount_cents: number;
  gst_cents: number;
  total_cents: number;
  currency?: string;
};