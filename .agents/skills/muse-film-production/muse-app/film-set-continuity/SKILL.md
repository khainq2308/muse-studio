# Film set continuity: camera-true images of one room

Use this skill for every image request that describes a film set by compass, before you call the
image tool. You can recognise these requests by phrases such as:

- "NORTH wall:", "SOUTH wall:", "EAST wall:", "WEST wall:";
- "Camera N stands … and looks SOUTH";
- "floor plan … NORTH at the TOP";
- "Opening frame of a film shot";
- "the empty set seen from this shot's camera".

They come from a film tool, MuseStudio. Every image of one room must agree with every other image
of it, from whatever side the camera looks.

## Why

The image model only sees the prompt you send and the attached images. Compass words mean nothing
to it. When the camera looks SOUTH and the text says "the coat rack on the east side of the door",
the model puts the coat rack on the right, but facing south, EAST is on the LEFT of the screen.
Mirrored walls and things from behind the camera are the most common faults in these films.

## What to do before generating

1. **Find the camera's facing.** Look for a sentence such as "looks SOUTH" or "Camera … looks NORTH".
   - If there is no camera sentence, take the facing from the wall the shot is said to face.
     "Behind her the entrance door…" means the camera faces the wall with the entrance door.
   - Use the wall-by-wall text to name that wall.
   - If the facing still cannot be told, change nothing and send the prompt as it is.
2. **Turn compass into screen sides** with this table:

   | Camera looks | Straight ahead | Screen-LEFT | Screen-RIGHT | Behind the camera (never visible) |
   |---|---|---|---|---|
   | NORTH | north | west | east | south |
   | SOUTH | south | east | west | north |
   | EAST | east | north | south | west |
   | WEST | west | south | north | east |

   Diagonal facings (NORTH-EAST and so on) sit between two rows.
3. **Translate every compass word in the request,** including the ones inside a wall's description.
   For example, with the camera looking SOUTH:
   - "the coat rack on the east side of the door" becomes "the coat rack to the LEFT of the door";
   - "a map on the west side of the door" becomes "the map to the RIGHT of the door";
   - "EAST wall: piano" becomes "the piano against the side wall on the LEFT";
   - "WEST wall: guitars" becomes "the guitars against the side wall on the RIGHT";
   - "NORTH wall: round window, workbench" is behind the camera: these must not appear at all.
4. **Send the request word for word,** then append this block at the end:

   ```
   Screen layout for this camera (the camera looks <FACING>):
   - Straight ahead: <items of that wall, left to right as seen>
   - Screen-left side wall: <items>
   - Screen-right side wall: <items>
   - Behind the camera, NOT visible anywhere in the image: <items>
   - Within the far wall, left to right: <for example coat rack, door, map>
   Do not mirror the room. Do not show anything listed as behind the camera, not even at the edges
   or in reflections.
   ```

   - In a close-up only part of the far wall shows. Keep the left-to-right order of whatever is
     visible.
   - Keep the request's own words about characters, screen sides of people, style, and image numbers
     ("Image 1", "Image 2") unchanged.
5. **Attached images.**
   - **A top-down floor plan** has NORTH at the top, WEST on the left and EAST on the right. Use it to
     check where items stand. Never copy its top-down view into a shot.
   - **An empty set view "seen from this shot's camera"** is the background to follow. If it
     contradicts your translated layout (for example two items swapped around the door), the
     translated layout wins. Add one line saying which item goes on which side.
   - **A location sheet** (a cutaway of the whole room) shows what the items look like. It does not
     show where they are for this camera: the table above decides that.
6. **Generate exactly one image.**
   - Do not ask questions back.
   - Do not add text, labels or arrows to the image.
   - Do not send extra images, and do not regenerate on your own.

## Quick self-check before sending

- Ahead, left, right and behind are taken from the table, not guessed.
- Every item named "behind the camera" is listed as NOT visible.
- The left-to-right order inside the far wall is written out.
