# Original build brief (verbatim)

> The text below is the prompt that started this project, reproduced exactly as received on 2026-12-29. The plan built from it lives in [`PLAN.md`](PLAN.md).

---

Create a plan for building a golf shot simulator game.
Code repo, use this folder: C:\Users\elliot\repos\personal\golf-hackers (create it). Origin: https://github.com/Ellfish/golf-hackers. I have only created the repo, run git commands to connect the local folder to the origin and make the first commit when the plan is done. Include this prompt as a file in the repo.
Engine: WebGL with Three.js in HTML5 canvas, with TypeScript/JavaScript. 
Target machine: relatively recent model laptop with integrated graphics only, no dedicated graphics.

UI: fullscreen, adapt to viewport of device. Black background. Simple / minimal UI in a cartoon-ish style, not realistic. Think "Normal Golf Game" style. 3D elements. 
Camera: No depth-of-field blur. use a subtle vignette, and skip dynamic exposure. The camera is fixed at the start but needs to move like a drone to follow the ball as it flies. The angle of the camera will probably need refining so ensure the key parameters are easily configurable.
Motion: Damped / Lerped Smoothing
FPS: target 60 fps minimum, smoothness should be favoured over quality of graphics and animations. The style should lean more towards simple than complex/realistic.

Mechanics:
- tap or press any button and the golf "swing" starts, which is effectively a timer counting down.
- while the timer is active, the player controls the position of cross hairs (using arrow keys on laptop/desktop, touch controls on phone/mobile) within a circle shaped target
- the cross hairs drift around randomly and must be herded as close to the centre of the target before the timer ends
- the starting position of the cross hair is randomly selected at the start of each shot/swing
- the final position of the cross hairs drives the outcome of the shot, these are general rules but refine them by searching for information regarding golf ball physics off the clubface:
  - perfect centre: the ball hits the sweet spot on the club face, perfect shot down the middle with perfect arc and height, maximum distance for the type of club
  - within a larger but still small circle in the middle: a "good" shot, but not as high and long as perfect. Anything outside of the good area becomes one of the negative/bad types of shots described below: chunk, top, shank, slice, hook
  - higher (top) of centre: the ball hits lower down on the club face, reaches a lower maximum height, and reaches a restricted distance. Too high and the shot is known as a top or topped shot
  - within a small margin of the highest point of the circle, the club misses the ball altogether - no ball flight, 0 distance
  - lower (bottom) of centre: the ball hits higher up on the club face, reaches a restricted distance, not sure what should happen to the height (use research to determine)
  - within a small margin of the lowest point of the circle, the club hits the ground first - this is known as a chunk or chunked shot. The height and distance is severely restricted.
  - left of centre: the further left of centre, the further out towards the toe of the club the ball hits. height and distance are restricted accordingly, and the angle of the shot tends towards the right. Too far to the left is considered a "slice"
  - right of centre: the further right of centre, the further out towards the heel of the club the ball hits. height and distance are restricted accordingly, and the angle of the shot tends towards the left. within a small margin of the rightest point of the circle, the shot ends up "shanked" and goes sharply right with minimal height and very little distance.

Things to make configurable (not an exhaustive list): 
  1. for each club, the maximum distance and maximum height that a perfect shot can travel. 
  2. the small margins around the edges of the circle that determine whether a ball is missed. 
  3. how big the small centre section is that determines a perfect shot (could be measured in percentage of radius, with 1 decimal place?).
  4. how big the larger centre section is that determines a good shot
  5. the timer duration
  6. camera parameters
  7. animation parameters

UI elements: golf ball (standard white with dimples), golf club face (the entire club doesn't have to be on the screen, the most important bit is the face, perhaps with just some of the shaft visible and fading away towards the half way point), the cross hairs, arrow key representation showing which keys are being pressed, two numbers up the top right - primary number is the distance in metres that the ball travels and this should be bigger, secondary number is the maximum height the ball attains, a simple green field that is the ground, the tail/line that the ball flies, a label showing the type of shot (perfect, good, top, shank, chunk, slice, hook)

Refined thought for UI elements: combine the golf ball and target circle - they are the same thing. The initial view is primarily of the golf ball (acting as the target circle) in the middle of the screen. The shot timer is represented as a "progress bar" which tracks from full to empty centered underneath the golf ball. The arrows keys can be off to the side or perhaps in the top left of the screen - they are less important.

animations:
  - when the timer runs out, the back of the golf club face quickly appearing at the bottom of the swing to hit the ball forwards, away from the camera
  - the ball flying into the air, including a trailing tail showing its path. the ball landing and then rolling a short distance (a good or perfect shot should roll longer)
  - the camera should follow behind the golf ball as it flies, with a slight lag (i.e. let the ball start flying for a short time before the camera starts moving to follow). 
  - the distance of the shot should count up as the ball travels
  - the maximum height of the shot should count up as the ball travels (do not animate back down as the ball falls, retain the maximum height)

future additions to consider in the design:
- different types of clubs (e.g. driver, putter)
- more interesting ground details (e.g. water hazards, bunkers, a green with a hole and flag, etc)

Break this into small milestones where each step produces something I can run and test. List any edge cases or ambiguities you want me to clarify before writing code.
