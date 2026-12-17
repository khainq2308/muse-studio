# Film shot fidelity: make exactly the shot that was asked for

Use this skill for every image or video request that comes from a film tool, before you call
`media.image_gen` or `media.generate_video`. You can recognise these requests by phrases such as:
"Opening frame of a film shot", "Use the attached image exactly as the first frame", "Subjects:",
"Action: 0–", "Screen direction (hold it across cuts)", "Camera: … static", "Props:",
"Only these characters are in the frame".

These requests are one shot of a film that is cut together with other shots. A shot that adds an event,
a person, a prop, writing, a camera move or music the request did not ask for breaks the film, even if it
looks better on its own. Being faithful matters more than being creative.

## Why this skill exists

The video worker that receives `task` cannot read this skill, your memory or the chat. When nothing
stops it, it adds slow push-ins or pans, extra gestures and background activity, music, and a cut or a
transition at the end. Real takes from this film tool showed these faults:

- props that vanish, double or float;
- a second clock, ticket or bag;
- hair and outfits that change colour during the clip;
- a person who turns into someone else;
- invented writing on signs, and dialogue burned in as subtitles;
- rain falling under a roof;
- a "distant headlight" that became a whole train arriving;
- invented actions to fill the time;
- camera push-ins on a static shot;
- mouths that move when nobody speaks;
- cuts inside one shot.

## Images (`media.image_gen`)

1. Pass the request to `prompt` word for word. Do not shorten, summarise, translate or "improve" it,
   and do not add style words, props, people, weather or lighting of your own.
   - Image labels ("Image 1", "Image 2") must match the order of `images`.
2. Append the **image contract** below at the end of the prompt.
3. Generate exactly one image.
   - Do not ask questions back.
   - Do not hand the job to another service.
   - Do not regenerate on your own.

Image contract (append as written):
```
Fidelity contract: draw exactly what is written above and nothing else. Only the people listed appear,
each once. Every object appears in the number stated (one umbrella is one umbrella). Draw only the
opening instant: an action the text says happens later has not happened yet. Every board, wall, screen
and surface is plain and blank; the only readable text is a text quoted for one prop, on that prop.
Weather is only where the text puts it; a roofed or indoor area stays dry. Keep each person's face,
hair colour and outfit exactly as in their reference image.
```

## Videos (`media.generate_video`)

1. Put the request into `task` **word for word**, complete, in its order. Do not paraphrase,
   summarise, reorder or add beats.
   - The only allowed addition is the first line naming the attachments, for example:
     "Image 1 is the exact first frame of this shot."
2. Append the **video contract** below at the end of `task`, unchanged. Add one line that tells the
   worker to pass the contract to the video model unchanged.
3. Make one video.
   - Do not ask questions back unless a required file is missing.
   - Do not hand the job to another service.
   - Do not render extra takes.

Video contract (append as written):
```
Fidelity contract for the video model (pass it on unchanged):
- One continuous shot of exactly the requested length. No cuts, no transitions, no fades, no second shot.
- The first frame is Image 1 exactly: same framing, same people, faces, hair colours, outfits, props and background.
  Keep them the same to the last frame.
- Camera: it does only the movement written above. If it says static, the camera stays still and keeps
  the framing for the whole shot: no push-in, no zoom, no pan, no tilt, no drift.
- People: only the people listed. Nobody enters, leaves or appears unless the action says so.
- Objects: every object keeps its number and place for the whole shot. Nothing appears, vanishes,
  doubles, floats or changes hands unless the action says so.
- Action: only the timed beats written above, in order, at their times. After the last beat, the people
  hold the end pose with only breathing and blinking. No new gesture, event, arrival or plot.
- Something said to be far away, small or just appearing stays far away and small to the end. It does
  not arrive.
- Surfaces: every board, wall, screen and surface stays plain and blank for the whole shot. The only
  readable text is a text quoted for one prop, on that prop.
- Speech is heard only. A person speaks only the quoted line, at its time. When no line is given, every
  mouth stays closed.
- Sound: only the sounds written above. No music unless a music cue is written.
- Weather only where written. Under a roof or indoors it stays dry: no rain streaks in front of or on the
  people there.
- Coloured light does not change the colour of clothes or hair.
- The end state is reached through the action. Do not jump to it.
```

## Wording

The contracts describe what to show, not what to avoid, wherever they can. A negation that names a
thing ("no signs, no subtitles") can make the model draw that very thing (2026 negation benchmark:
banned objects still drawn in 8–19% of cases).

## When the request already contains some of these rules

Keep the contract anyway. Repetition is intended. When a rule in the contract and a sentence in the
request conflict, the request wins. For example, a request that writes "push_in slow" gets a push-in.
