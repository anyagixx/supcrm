# SUP

SUP is the system for managing client projects, requests for change, tasks, delivery, billing and workforce time. The legacy source calls itself a project-management system; “CRM” is a product label, not a separate sales-pipeline domain.

## Language

**SUP**:
The overall project, service-delivery and billing system.
_Avoid_: generic CRM backend, 1C clone

**Client**:
The counterparty organization that owns projects, systems, contracts and client employees.
_Avoid_: account, tenant, customer used interchangeably

**Project**:
A delivery engagement with a **Client**, contract, responsible manager, team, budget and lifecycle status.
_Avoid_: deal, opportunity

**RFC**:
A request for change represented by legacy `Document.Задание`; it groups work under a **Project** and may have child **Tasks**.
_Avoid_: incident used as the object name, assignment

**Task**:
An executable unit of work derived from an **RFC**, **Project** or another **Task**, with status, participants, dates and time values.
_Avoid_: ticket when referring to the governed Task object

**LUVr**:
The Лист учёта выполненных работ document that groups billable **Task** and **RFC** work for acceptance and payment.
_Avoid_: invoice, act used interchangeably

**Payslip**:
The Расчётный лист document that calculates employee compensation by participation role, rate, bonus and fixed allocation.
_Avoid_: payroll register

**Release**:
A controlled delivery package linking **Tasks** and **RFCs** for a **System**, with plan/fact dates and release history.
_Avoid_: deployment used as the business object

**Problem**:
A recorded issue with a class, status and one-to-one source and solution links to delivery objects.
_Avoid_: bug used for every Problem

**Work Entry**:
A periodic record of work performed by an employee on a **Task**, used for time, workload and billing projections.
_Avoid_: timesheet line

**Posting**:
The explicit lifecycle and ledger commit for a document, including movements, history and reversal behavior.
_Avoid_: save, publish

**Parity**:
Verified functional equivalence between confirmed active SUP behavior and the web replacement, demonstrated by metadata coverage and golden scenarios.
_Avoid_: pixel-perfect, copied code
