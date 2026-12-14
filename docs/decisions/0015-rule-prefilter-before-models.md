# A rule-based pre-filter before any model call

Most inbox mail is not about job applications: OTPs, receipts, newsletters, promotions.

## Decision
`prefilterEmail()` runs before the classifier and costs nothing:
- drop known consumer senders and transactional subjects (OTP, order, invoice, sale) unless recruiting words appear;
- keep mail from applicant-tracking systems and job platforms (Greenhouse, Lever, Workday, Naukri, HackerRank...);
- keep mail from domains of companies with open applications;
- keep mail with recruiting language, and drop the rest.

## Trade-offs
- A recruiter writing from a personal domain with no recruiting words is missed. Adding them as a contact (in chat: "recruiter is Priya, priya@x.com") makes their address known.
- The filter leans toward keeping mail: a false "keep" costs one cheap model call; a false "drop" loses an update.
