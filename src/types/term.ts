export type TermStatus = 'active' | 'expired' | 'scheduled' | 'pending_payment';
export type TermGatingState = 'NO_TERM_EVER' | 'ACTIVE_TERM' | 'TERM_EXPIRED';

// A family's purchase of one school term (table `terms`)
export type Term = {
  id: string;
  family_id: string;
  school_term_id: string;
  status: TermStatus;
  term_label?: string;
  start_date: string;
  end_date: string; // end exclusive
};

export type SchoolTerm = {
  id: string;
  label: string;
  start_date: string;
  end_date: string;
  is_active: boolean;
  created_at: string;
};

export type GatingSnapshot = {
  state: TermGatingState;
  active_term_id?: string | null;
  school_term_id?: string | null;
  end_date?: string | null;
  can_buy_individual_class: boolean;
  can_buy_term: boolean;
  purchased_session_ids: string[];
};
