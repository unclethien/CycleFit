# Exercise media match report

`pnpm media:fetch --dry-run` against the development database, 2026-09-05.

```
catalog 3240 · dataset 1324 · matched 45 · ambiguous 0 · duplicates 1 · no candidate 1278
```

## The count, and why it is not the one the phase predicted

The phase expected "roughly the openGym overlap (order of 1,000 matches out of
3,240)". The real overlap is 45. openGym gets full coverage because
`hasaneyldrm/exercises-dataset` _is_ its catalog — every exercise openGym knows
about came from that file. CycleFit's Knowledge Base came from a different
place, and the two describe different populations of exercise:

- the dataset is a gym-machine catalog: leverage machines, cable stacks, Smith
  machines, sleds, stretches and warm-ups;
- the Knowledge Base is a functional-fitness catalog, thick with clubbell,
  macebell, sandbag, sled-drag and kettlebell-complex work the dataset has never
  heard of.

Three independent measurements agreed before any code was written: exact
normalized name gives 35, order-and-plural-insensitive token sets give 44 unique
plus 1 ambiguous, and the loosest defensible rule — every dataset word contained
in some catalog name — gives 57 unique but 203 ambiguous and 1,064 dataset rows
with no candidate at all. No deterministic normalization closes the gap, and
fuzzy matching is out of scope by decision: an exercise showing the animation of
a different movement is worse than an exercise showing no animation.

The 45 are not a random 45. They are disproportionately the compound barbell
lifts — bench, row, deadlift, squat, press, shrug, good morning — which is the
part of the catalog a person actually programs.

## What matched

| Knowledge Base exercise                    | Dataset row                                          | Route | Settled by equipment |
| ------------------------------------------ | ---------------------------------------------------- | ----- | -------------------- |
| Barbell Bench Press                        | barbell bench press                                  | name  | no                   |
| Barbell Bent Over Row                      | barbell bent over row                                | name  | no                   |
| Barbell Bicep Curl                         | barbell biceps curl (with arm blaster)               | words | no                   |
| Barbell Close Grip Bench Press             | barbell close-grip bench press                       | name  | no                   |
| Barbell Close Grip Incline Bench Press     | barbell incline close grip bench press               | words | no                   |
| Barbell Decline Bench Press                | barbell decline bench press                          | name  | no                   |
| Barbell Front Raise                        | barbell front raise                                  | name  | no                   |
| Barbell Glute Bridge                       | barbell glute bridge                                 | name  | no                   |
| Barbell Good Morning                       | barbell good morning                                 | name  | no                   |
| Barbell Incline Bench Press                | barbell incline bench press                          | name  | no                   |
| Barbell Overhead Squat                     | barbell overhead squat                               | name  | no                   |
| Barbell Pendlay Row                        | barbell pendlay row                                  | name  | no                   |
| Barbell Rack Pull                          | barbell rack pull                                    | name  | no                   |
| Barbell Reverse Grip Bent Over Row         | barbell reverse grip bent over row                   | name  | no                   |
| Barbell Reverse Grip Decline Bench Press   | barbell reverse grip decline bench press             | name  | no                   |
| Barbell Reverse Grip Incline Bench Press   | barbell reverse grip incline bench press             | name  | no                   |
| Barbell Romanian Deadlift                  | barbell romanian deadlift                            | name  | no                   |
| Barbell Seated Calf Raise                  | barbell seated calf raise                            | name  | no                   |
| Barbell Seated Good Morning                | barbell seated good morning                          | name  | no                   |
| Barbell Seated Overhead Press              | barbell seated overhead press                        | name  | no                   |
| Barbell Seated Overhead Tricep Extension   | barbell seated overhead triceps extension            | words | no                   |
| Barbell Shrug                              | barbell shrug                                        | name  | no                   |
| Barbell Standing Overhead Tricep Extension | barbell standing overhead triceps extension          | words | no                   |
| Barbell Sumo Deadlift                      | barbell sumo deadlift                                | name  | no                   |
| Barbell Thruster                           | barbell thruster                                     | name  | no                   |
| Barbell Zercher Squat                      | barbell zercher squat                                | name  | no                   |
| Cable Hip Adduction                        | cable hip adduction                                  | name  | no                   |
| Cable Kneeling Crunch                      | cable kneeling crunch                                | name  | no                   |
| Cable Pull Through                         | cable pull through (with rope)                       | words | no                   |
| Cable Reverse Crunch                       | cable reverse crunch                                 | name  | no                   |
| Cable Seated Crunch                        | cable seated crunch                                  | name  | no                   |
| Double Kettlebell Push Press               | kettlebell double push press                         | words | no                   |
| Double Kettlebell Snatch                   | kettlebell double snatch                             | words | no                   |
| Double Kettlebell Windmill                 | kettlebell double windmill                           | words | no                   |
| Dumbbell Goblet Squat                      | dumbbell goblet squat                                | name  | no                   |
| Dumbbell Pullover                          | dumbbell pullover                                    | name  | no                   |
| EZ Bar Close Grip Bench Press              | ez-bar close-grip bench press                        | name  | no                   |
| EZ Bar Reverse Grip Bent Over Row          | ez bar reverse grip bent over row                    | name  | no                   |
| Kettlebell Goblet Squat                    | kettlebell goblet squat                              | name  | no                   |
| Kettlebell Swing                           | kettlebell swing                                     | name  | no                   |
| Ring Dips                                  | ring dips                                            | name  | no                   |
| Single Arm Dumbbell Overhead Carry         | dumbbell single arm overhead carry                   | words | no                   |
| Stability Ball Crunch                      | stability ball crunch (full range hands behind head) | words | no                   |
| Tire Flip                                  | tire flip                                            | name  | no                   |
| Trap Bar Deadlift                          | trap bar deadlift                                    | name  | no                   |

Routes: `name` is an exact match after `normalizeAlias`, `words` is the same set
of meaningful words in any order. No match this run needed the equipment
tie-break, and nothing was ambiguous.

Three matches came through a dropped parenthetical: `barbell biceps curl (with
arm blaster)`, `cable pull through (with rope)` and `stability ball crunch (full
range hands behind head)`. The parenthetical is dropped so that the dataset's
`(female)` and `(male)` re-shoots of the same lift collapse onto one key instead
of landing in the ambiguous pile. The movement in all three clips is the one the
Knowledge Base names; the parenthetical describes the setup, not a different
lift.

One duplicate: the dataset carries `barbell seated calf raise` twice. The lower
dataset id wins, deterministically, so a re-run does not re-download.

## What did not match

1,278 dataset rows have no Knowledge Base counterpart at all. The first forty,
as a sample of the shape:

First 40 dataset rows with no candidate:

- 3/4 sit-up
- 45° side bend
- air bike
- all fours squad stretch
- alternate heel touchers
- alternate lateral pulldown
- ankle circles
- archer pull up
- archer push up
- arm slingers hanging bent knee legs
- arm slingers hanging straight legs
- arms apart circular toe touch (male)
- arms overhead full sit-up (male)
- assisted chest dip (kneeling)
- assisted hanging knee raise
- assisted hanging knee raise with throw down
- assisted lying calves stretch
- assisted lying glutes stretch
- assisted lying gluteus and piriformis stretch
- assisted lying leg raise with lateral throw down
- assisted lying leg raise with throw down
- assisted motion russian twist
- assisted parallel close grip pull-up
- assisted prone hamstring
- assisted prone lying quads stretch
- assisted prone rectus femoris stretch
- assisted pull-up
- assisted seated pectoralis major stretch with stability ball
- assisted side lying adductor stretch
- assisted sit-up
- assisted standing chin-up
- assisted standing pull-up
- assisted standing triceps extension (with towel)
- assisted triceps dip (kneeling)
- assisted wide-grip chest dip (kneeling)
- astride jumps (male)
- back and forth step
- back extension on exercise ball
- back lever
- back pec stretch

The other 3,195 Knowledge Base exercises render the placeholder glyph, exactly
as they did before this phase.

## The signal that this should be revisited

A future Knowledge Base import that brings in machine-based exercises would move
this number. Re-run `pnpm media:fetch --dry-run` after any workbook import and
compare. Ambiguity above zero is the other signal worth watching: it means two
catalog exercises now answer to one dataset name, and the matcher is skipping
both rather than choosing.
